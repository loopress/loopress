import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Notice, TextControl } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch, ApiError } from '../api';
import type { SiteReportState } from '../types';
import { SITE_REPORT_CONTENTS } from './consent';

// Saving sends one report right away, so the answer tells the admin whether the token works:
// a rejected token (revoked, or issued for another site) is not kept.
export function SiteReportSettings() {
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState('');

    const { data } = useQuery<SiteReportState>({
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
    });

    const busy = !data || connect.isPending || disconnect.isPending;
    const cloned = data?.connectedUrl != null && data.connectedUrl !== data.url;

    return (
        <div style={{ maxWidth: 480 }}>
            {data?.connected ? (
                <>
                    <p style={{ marginTop: 0 }}>
                        {createInterpolateElement(
                            /* translators: 1: the connected environment token, shown as code, 2: what a site report contains. */
                            sprintf(__('Connected with <code>%1$s</code>. %2$s', 'loopress'), data.token ?? '', SITE_REPORT_CONTENTS),
                            { code: <code /> },
                        )}
                    </p>
                    {connect.data?.result === 'unreachable' && (
                        <Notice status="warning" isDismissible={false}>
                            {__('Environment token saved, but the Loopress console could not be reached. The next report will retry.', 'loopress')}
                        </Notice>
                    )}
                    {cloned && (
                        <Notice status="warning" isDismissible={false}>
                            {/* translators: %s: the URL the environment token was connected from. */ sprintf(__('This environment token was connected from %s. The console rejects reports from this site: generate an environment token for this environment and paste it here.', 'loopress'), data.connectedUrl ?? '')}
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
                        {/* translators: %s: what a site report contains. */ sprintf(__('Nothing is sent until you connect with an environment token. %s', 'loopress'), SITE_REPORT_CONTENTS)}
                    </p>
                    <TextControl
                        label={__('Environment token', 'loopress')}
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
