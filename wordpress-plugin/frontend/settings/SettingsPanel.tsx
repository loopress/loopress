import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@wordpress/components';
import { __ } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { ApiNamespaceSettings } from '../api-routes/ApiNamespaceSettings';
import { Section } from '../ui';
import { SentrySettings } from './SentrySettings';
import { SiteReportSettings } from './SiteReportSettings';
import { UsageStatsSettings } from './UsageStatsSettings';

// One reset button for every Loopress setting rendered on this tab, not one per feature
// card: as more settings join SentrySettings here, they only need their own query key
// invalidated below, not their own reset endpoint or button.
export function SettingsPanel() {
    const queryClient = useQueryClient();

    const { mutate: resetAll, isPending } = useMutation({
        mutationFn: () => apiFetch('/settings', { method: 'DELETE' }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['sentry-consent'] });
            queryClient.invalidateQueries({ queryKey: ['usage-stats-consent'] });
            queryClient.invalidateQueries({ queryKey: ['api-namespace'] });
            queryClient.invalidateQueries({ queryKey: ['site-report'] });
        },
    });

    return (
        <>
<<<<<<< Updated upstream
            <Section title={__('REST routes', 'loopress')}>
=======
            <Section title="REST routes">
>>>>>>> Stashed changes
                <ApiNamespaceSettings />
            </Section>
            <Section title={__('Console', 'loopress')} description={__("Show this site's versions, plugins and pending updates in the Loopress console.", 'loopress')}>
                <SiteReportSettings />
            </Section>
            <Section title={__('Data sharing', 'loopress')} description={__('What this site sends to Loopress.', 'loopress')}>
                <SentrySettings />
                <UsageStatsSettings />
            </Section>
            <Button
                variant="tertiary"
                size="small"
                disabled={isPending}
                onClick={() => {
<<<<<<< Updated upstream
                    if (window.confirm(__('Reset every Loopress setting to its default, including the REST routes namespace and the console connection?', 'loopress'))) resetAll();
=======
                    if (window.confirm('Reset every Loopress setting to its default, including the REST routes namespace and the console connection?')) resetAll();
>>>>>>> Stashed changes
                }}
            >
                {__('Reset all settings to default', 'loopress')}
            </Button>
        </>
    );
}
