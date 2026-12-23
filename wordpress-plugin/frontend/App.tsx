import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Notice, Spinner } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from './api';
import { AppShell } from './AppShell';
import { DependencyManagement } from './dependencies/DependencyManagement';
import { CodePanel } from './CodePanel';
import { ConfigPanel } from './config/ConfigPanel';
import { FullIssues } from './overview/FullIssues';
import { LogsPanel } from './logs/LogsPanel';
import { Overview } from './overview/Overview';
import { PerformancePanel } from './performance/PerformancePanel';
import { SettingsPanel } from './settings/SettingsPanel';
import { SentryConsentAlert } from './settings/SentryConsentAlert';
import { UsageStatsConsentAlert } from './settings/UsageStatsConsentAlert';
import { UpdateCheck } from './update/UpdateCheck';
import { TabErrorBoundary } from './ErrorBoundary';
import { useHashTab } from './useHashTab';

// No Diagnostics tab: platform and webserver checks live in WordPress's own Site Health
// (see Infrastructure\SiteHealth), and the Dependencies tab shows them only when something is
// wrong. No update banner either: Loopress Full updates natively from the Plugins page, the header's
// "Check for updates" only forces that check now (UpdateCheck).
const TABS = [
    { name: 'overview', title: __('Overview', 'loopress') },
    { name: 'config', title: __('Config', 'loopress') },
    { name: 'code', title: __('Code', 'loopress') },
    { name: 'dependencies', title: __('Dependencies', 'loopress') },
    { name: 'performance', title: __('Performance', 'loopress') },
    { name: 'logs', title: __('Logs', 'loopress') },
    { name: 'settings', title: __('Settings', 'loopress') },
];
const TAB_NAMES = TABS.map((tab) => tab.name);

const PANELS: Record<string, React.ReactNode> = {
    config: <ConfigPanel />,
    code: <CodePanel />,
    dependencies: <DependencyManagement />,
    performance: <PerformancePanel />,
    logs: <LogsPanel />,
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
            /* translators: %s: the error that stopped the dependencies from loading. */
            message: sprintf(__('%s. Dependencies cannot be repaired from wp-admin on this site, run composer install on the server instead.', 'loopress'), autoloadError ?? ''),
        };
    }
    if (repairing) return { status: 'warning', message: __('Repairing dependencies...', 'loopress') };
    if (done) return { status: 'success', message: __('Dependencies repaired successfully.', 'loopress') };
    if (failed) return { status: 'error', /* translators: %s: the error that stopped the dependencies from loading. */ message: sprintf(__('Auto-repair failed: %s', 'loopress'), autoloadError ?? '') };
    return { status: 'warning', /* translators: %s: the error that stopped the dependencies from loading. */ message: sprintf(__('%s, repairing...', 'loopress'), autoloadError ?? '') };
}

export default function App() {
    const queryClient = useQueryClient();
    const { activeTab } = useHashTab(TAB_NAMES, 'overview');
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
    }, [canRepair, autoRepair]);

    const repair = repairNotice(canRepair, autoRepairing, autoRepairDone, autoRepairFailed);

    return (
        <AppShell edition="Full" actions={<UpdateCheck />} tabs={TABS} activeTab={activeTab}>
            <SentryConsentAlert />
            <UsageStatsConsentAlert />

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

            <div style={{ marginTop: 16 }}>
                <TabErrorBoundary key={activeTab}>
                    {PANELS[activeTab] ?? <><FullIssues /><Overview /></>}
                </TabErrorBoundary>
            </div>
        </AppShell>
    );
}
