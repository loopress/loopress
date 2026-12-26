import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { refreshBadge } from '../helpers';
import { ApiNamespaceSettings } from '../api-routes/ApiNamespaceSettings';
import { Section } from '../ui';
import { SampleRate } from '../performance/SampleRate';
import { Threshold } from '../performance/Threshold';
import { SentrySettings } from './SentrySettings';
import { SiteReportSettings } from './SiteReportSettings';
import { UsageStatsSettings } from './UsageStatsSettings';

// One reset button for every Loopress setting rendered on this tab, not one per feature
// card: as more settings join SentrySettings here, they only need their own query key
// invalidated below, not their own reset endpoint or button.
export function SettingsPanel() {
    const queryClient = useQueryClient();

    const { mutate: resetAll, isPending, error } = useMutation({
        mutationFn: () => apiFetch('/settings', { method: 'DELETE' }),
        // A failed answer may still have reset them: read again either way.
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey: ['sentry-consent'] });
            void queryClient.invalidateQueries({ queryKey: ['usage-stats-consent'] });
            void queryClient.invalidateQueries({ queryKey: ['api-namespace'] });
            void queryClient.invalidateQueries({ queryKey: ['site-report'] });
            void queryClient.invalidateQueries({ queryKey: ['profile-sample-rate'] });
            void queryClient.invalidateQueries({ queryKey: ['profile-threshold'] });
            void queryClient.invalidateQueries({ queryKey: ['logs'] });
            void queryClient.invalidateQueries({ queryKey: ['performance'] });
            refreshBadge();
        },
    });

    return (
        <>
            <Section title={__('REST routes', 'loopress')}>
                <ApiNamespaceSettings />
            </Section>
            <Section title={__('Console', 'loopress')} description={__("Show this site's versions, plugins, pending updates and errors in the Loopress console.", 'loopress')}>
                <SiteReportSettings />
            </Section>
            <Section title={__('Request profiling', 'loopress')} description={__('What the request profiler writes to its log on this site, for the Performance tab. Nothing is sent from this log unless you connect the site to the console, which gets hourly sums of its errors and performance.', 'loopress')}>
                <Threshold />
                <SampleRate />
            </Section>
            <Section title={__('Data sharing', 'loopress')} description={__('What this site sends to Loopress.', 'loopress')}>
                <SentrySettings />
                <UsageStatsSettings />
            </Section>
            {error && (
                <Notice status="error" isDismissible={false}>
                    {/* translators: %s: the error message. */ sprintf(__('Could not confirm that the settings were reset: %s', 'loopress'), error.message)}
                </Notice>
            )}
            <Button
                variant="tertiary"
                size="small"
                disabled={isPending}
                onClick={() => {
                    if (window.confirm(__('Reset every Loopress setting to its default, including the REST routes namespace, the console connection and request profiling, which turns back on?', 'loopress'))) resetAll();
                }}
            >
                {__('Reset all settings to default', 'loopress')}
            </Button>
        </>
    );
}
