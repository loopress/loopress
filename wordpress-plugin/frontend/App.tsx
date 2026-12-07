import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Notice, Spinner, TabPanel } from '@wordpress/components';
import { apiFetch } from './api';
import { AppShell } from './AppShell';
import { DependencyManagement } from './dependencies/DependencyManagement';
import { CodePanel } from './CodePanel';
import { ConfigPanel } from './config/ConfigPanel';
import { FullIssues } from './overview/FullIssues';
import { Overview } from './overview/Overview';
import { SettingsPanel } from './settings/SettingsPanel';
import { SentryConsentAlert } from './settings/SentryConsentAlert';
import { UpdateCheck } from './update/UpdateCheck';
import { TabErrorBoundary } from './ErrorBoundary';
import { useHashTab } from './useHashTab';

// No Diagnostics tab: platform and webserver checks live in WordPress's own Site Health
// (see Infrastructure\SiteHealth), and the Dependencies tab shows them only when something is
// wrong. No update banner either: Loopress Full updates natively from the Plugins page, the header's
// "Check for updates" only forces that check now (UpdateCheck).
const TABS = [
    { name: 'overview', title: 'Overview' },
    { name: 'config', title: 'Config' },
    { name: 'code', title: 'Code' },
    { name: 'dependencies', title: 'Dependencies' },
    { name: 'settings', title: 'Settings' },
];
const TAB_NAMES = TABS.map((tab) => tab.name);

const PANELS: Record<string, React.ReactNode> = {
    config: <ConfigPanel />,
    code: <CodePanel />,
    dependencies: <DependencyManagement />,
    settings: <SettingsPanel />,
};

const { autoloadError, composerWritable } = window.loopressData;

function repairNotice(
    canRepair: boolean,
    repairing: boolean,
    done: boolean,
    failed: boolean,
): { status: 'error' | 'success' | 'warning'; message: string } {
    if (!canRepair) {
        return {
            status: 'error',
            message: `${autoloadError}. Dependencies cannot be repaired from wp-admin on this site, run composer install from your deployment instead.`,
        };
    }
    if (repairing) return { status: 'warning', message: 'Repairing dependencies...' };
    if (done) return { status: 'success', message: 'Dependencies repaired successfully.' };
    if (failed) return { status: 'error', message: `Auto-repair failed: ${autoloadError}` };
    return { status: 'warning', message: `${autoloadError}, repairing...` };
}

export default function App() {
    const queryClient = useQueryClient();
    const { activeTab, onSelect } = useHashTab(TAB_NAMES, 'overview');
    // Repairing runs composer install: the endpoint answers only on a local or development site.
    const canRepair = composerWritable !== false;

    const {
        mutate: autoRepair,
        isPending: autoRepairing,
        isSuccess: autoRepairDone,
        isError: autoRepairFailed,
    } = useMutation({
        mutationFn: () => apiFetch('/composer/repair', { method: 'POST' }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['installed-packages'] }),
    });

    useEffect(() => {
        if (autoloadError && canRepair) autoRepair();
    }, []);

    const repair = repairNotice(canRepair, autoRepairing, autoRepairDone, autoRepairFailed);

    return (
        <AppShell edition="Full" actions={<UpdateCheck />}>
            <SentryConsentAlert />

            {autoloadError && (
                <div style={{ marginBottom: 20 }}>
                    <Notice status={repair.status} isDismissible={false}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {autoRepairing && <Spinner />}
                            <span>{repair.message}</span>
                        </div>
                    </Notice>
                </div>
            )}

            <TabPanel key={activeTab} tabs={TABS} initialTabName={activeTab} onSelect={onSelect}>
                {(tab) => (
                    <div style={{ marginTop: 16 }}>
                        <TabErrorBoundary key={tab.name}>
                            {PANELS[tab.name] ?? <><FullIssues /><Overview /></>}
                        </TabErrorBoundary>
                    </div>
                )}
            </TabPanel>
        </AppShell>
    );
}
