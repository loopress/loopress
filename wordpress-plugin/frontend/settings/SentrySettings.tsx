import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ToggleControl } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import type { SentryConsent } from '../types';
import { CRASH_REPORT_CONTENTS } from './consent';

export function SentrySettings() {
    const queryClient = useQueryClient();

    const { data } = useQuery<SentryConsent>({
        queryKey: ['sentry-consent'],
        queryFn: () => apiFetch<SentryConsent>('/sentry/consent'),
    });

    const { mutate: setEnabled, isPending } = useMutation({
        mutationFn: (enabled: boolean) => apiFetch<SentryConsent>('/sentry/consent', {
            method: 'PUT',
            body: JSON.stringify({ enabled }),
        }),
        onSuccess: (consent) => queryClient.setQueryData(['sentry-consent'], consent),
    });

    return (
        <div style={{ maxWidth: 640 }}>
            <ToggleControl
                label={__('Send crash reports to Loopress', 'loopress')}
                checked={data?.enabled ?? false}
                disabled={!data || isPending}
                onChange={(enabled: boolean) => setEnabled(enabled)}
                help={data?.enabled === null ? /* translators: %s: what a crash report contains. */ sprintf(__('Not decided yet. %s', 'loopress'), CRASH_REPORT_CONTENTS) : CRASH_REPORT_CONTENTS}
            />
        </div>
    );
}
