import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Notice, TextControl } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch, ApiError } from '../api';
import { errorText } from '../helpers';
import type { SiteReportState } from '../types';
import { ErrorNotice } from '../ui';
import { SITE_REPORT_CONTENTS } from './consent';

// Saving sends one report right away, so the answer tells the admin whether the token works:
// a rejected token (revoked, or issued for another site) is not kept.
export function SiteReportSettings() {
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState('');

    const { data, isError, error: loadError, refetch } = useQuery<SiteReportState>({
        queryKey: ['site-report'],
        queryFn: () => apiFetch<SiteReportState>('/site-report'),
    });

    const connect = useMutation({
        mutationFn: (token: string) => apiFetch<SiteReportState>('/site-report', {
            method: 'PUT',
            body: JSON.stringify({ token }),
        }),
        onSuccess: (state) => {
            queryClient.setQueryData(['site-report'], state);
            setDraft('');
        },
    });

    const disconnect = useMutation({
        mutationFn: () => apiFetch<SiteReportState>('/site-report', { method: 'DELETE' }),
        onSuccess: (state) => {
            queryClient.setQueryData(['site-report'], state);
            connect.reset();
        },
        onError: () => queryClient.invalidateQueries({ queryKey: ['site-report'] }),
    });

    const busy = !data || connect.isPending || disconnect.isPending;
    const cloned = data?.connectedUrl != null && data.connectedUrl !== data.url;

    return (
        <div style={{ maxWidth: 480 }}>
            {data?.errorsOff === 'profiling' && (
                <Notice status="info" isDismissible={false}>
                    {__('Profiling is off, so nothing is measured, and no errors or performance data are sent. Turn it on under Request profiling, on this page.', 'loopress')}
                </Notice>
            )}
            {data?.errorsOff === 'multisite' && (
                <Notice status="info" isDismissible={false}>
                    {__('No errors or performance data are sent from a multisite: its logs hold every site of the network.', 'loopress')}
                </Notice>
            )}
            {data?.errorsProblem && (
                <Notice status="error" isDismissible={false}>
                    {/* translators: %s: why the console refused the report. */ sprintf(__('Errors are not sent: %s', 'loopress'), data.errorsProblem)}
                </Notice>
            )}
            {isError && <ErrorNotice message={errorText(loadError, __('Failed to load the console connection.', 'loopress'))} onRetry={() => void refetch()} />}
            {disconnect.error && <Notice status="error" isDismissible={false}>{errorText(disconnect.error, __('Failed to disconnect from the console.', 'loopress'))}</Notice>}
            {data?.connected ? (
                <>
                    <p style={{ marginTop: 0 }}>
                        {createInterpolateElement(
                            /* translators: 1: the connected site token, shown as code, 2: what a site report contains. */
                            sprintf(__('Connected with <code>%1$s</code>. %2$s', 'loopress'), data.token ?? '', SITE_REPORT_CONTENTS),
                            { code: <code /> },
                        )}
                    </p>
                    {connect.data?.result === 'unreachable' && (
                        <Notice status="warning" isDismissible={false}>
                            {__('Site token saved, but the Loopress console could not be reached. The next report will retry.', 'loopress')}
                        </Notice>
                    )}
                    {cloned && (
                        <Notice status="warning" isDismissible={false}>
                            {/* translators: %s: the URL the site token was connected from. */ sprintf(__('This site token was connected from %s. The console rejects reports from this site: generate a site token for this environment and paste it here.', 'loopress'), data.connectedUrl ?? '')}
                        </Notice>
                    )}
                    <Button
                        variant="secondary"
                        size="small"
                        isDestructive
                        disabled={busy}
                        onClick={() => disconnect.mutate()}
                        style={{ marginTop: 8 }}
                    >
                        {__('Disconnect', 'loopress')}
                    </Button>
                </>
            ) : (
                <>
                    <p style={{ marginTop: 0 }}>
                        <strong>{__('Send site reports to the Loopress console?', 'loopress')}</strong>{' '}
                        {/* translators: %s: what a site report contains. */ sprintf(__('Nothing is sent until you connect with a site token. %s', 'loopress'), SITE_REPORT_CONTENTS)}
                    </p>
                    <TextControl
                        label={__('Site token', 'loopress')}
                        value={draft}
                        disabled={busy}
                        onChange={setDraft}
                        help={__("Generate it in the Loopress console, from the environment's menu: Connect site. It starts with lps_site_.", 'loopress')}
                    />
                    {connect.error instanceof ApiError && (
                        <Notice status="error" isDismissible={false}>
                            {connect.error.message}
                        </Notice>
                    )}
                    <Button
                        variant="secondary"
                        size="small"
                        disabled={busy || draft.trim() === ''}
                        onClick={() => connect.mutate(draft.trim())}
                        style={{ marginTop: 8 }}
                    >
                        {__('Connect', 'loopress')}
                    </Button>
                </>
            )}
        </div>
    );
}
