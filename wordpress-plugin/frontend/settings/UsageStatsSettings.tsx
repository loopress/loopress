import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Notice, ToggleControl } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { errorText, refreshBadge } from '../helpers';
import type { UsageStatsConsent } from '../types';
import { ErrorNotice } from '../ui';
import { USAGE_STATS_CONTENTS } from './consent';

export function UsageStatsSettings() {
    const queryClient = useQueryClient();

    const { data, isError, error: loadError, refetch } = useQuery<UsageStatsConsent>({
        queryKey: ['usage-stats-consent'],
        queryFn: () => apiFetch<UsageStatsConsent>('/usage-stats/consent'),
    });

    const { mutate: setEnabled, isPending, error } = useMutation({
        mutationFn: (enabled: boolean) => apiFetch<UsageStatsConsent>('/usage-stats/consent', {
            method: 'PUT',
            body: JSON.stringify({ enabled }),
        }),
        onSuccess: (consent) => queryClient.setQueryData(['usage-stats-consent'], consent),
        // A failed answer may still have saved: read again.
        onError: () => queryClient.invalidateQueries({ queryKey: ['usage-stats-consent'] }),
        onSettled: refreshBadge,
    });

    return (
        <div style={{ maxWidth: 640, marginTop: 24 }}>
            {error && (
                <Notice status="error" isDismissible={false}>
                    {errorText(error, __('Failed to save the usage statistics setting.', 'loopress'))}
                </Notice>
            )}
            {isError && <ErrorNotice message={errorText(loadError, __('Failed to load the usage statistics setting.', 'loopress'))} onRetry={() => void refetch()} />}
            <ToggleControl
                label={__('Send anonymous usage statistics', 'loopress')}
                checked={data?.enabled ?? false}
                disabled={!data || isPending}
                onChange={(enabled: boolean) => setEnabled(enabled)}
                /* translators: %s: what the usage statistics contain. */
                help={sprintf(__('Off until you turn it on. %s', 'loopress'), USAGE_STATS_CONTENTS)}
            />
        </div>
    );
}
