import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Notice, ToggleControl } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { errorText, refreshBadge } from '../helpers';
import type { SentryConsent } from '../types';
import { ErrorNotice } from '../ui';
import { CRASH_REPORT_CONTENTS } from './consent';

export function SentrySettings() {
    const queryClient = useQueryClient();

    const { data, isError, error: loadError, refetch } = useQuery<SentryConsent>({
        queryKey: ['sentry-consent'],
        queryFn: () => apiFetch<SentryConsent>('/sentry/consent'),
    });

    const { mutate: setEnabled, isPending, error } = useMutation({
        mutationFn: (enabled: boolean) => apiFetch<SentryConsent>('/sentry/consent', {
            method: 'PUT',
            body: JSON.stringify({ enabled }),
        }),
        onSuccess: (consent) => queryClient.setQueryData(['sentry-consent'], consent),
        // A failed answer may still have saved: read again.
        onError: () => queryClient.invalidateQueries({ queryKey: ['sentry-consent'] }),
        onSettled: refreshBadge,
    });

    return (
        <div style={{ maxWidth: 640 }}>
            {error && <Notice status="error" isDismissible={false}>{errorText(error, __('Failed to save the crash reports setting.', 'loopress'))}</Notice>}
            {isError && <ErrorNotice message={errorText(loadError, __('Failed to load the crash reports setting.', 'loopress'))} onRetry={() => void refetch()} />}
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
