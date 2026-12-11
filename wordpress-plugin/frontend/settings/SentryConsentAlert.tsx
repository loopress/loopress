import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Notice } from '@wordpress/components';
import { __ } from '@wordpress/i18n';
import { apiFetch } from '../api';
import type { SentryConsent } from '../types';
import { ConsentButtons, CRASH_REPORT_CONTENTS } from './consent';

// Page-level banner (rendered in App.tsx, next to UpdateNotice), not inside the Settings
// tab: nobody has decided yet (first run, or right after a reset via SettingsPanel) is a
// state worth surfacing regardless of which tab is open, not something only visible to an
// admin who happens to click into Settings.
export function SentryConsentAlert() {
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

    if (data?.enabled !== null) return null;

    return (
        <div style={{ maxWidth: 600, marginBottom: 20 }}>
            <Notice status="info" isDismissible={false}>
                <p style={{ marginTop: 0 }}>
                    <strong>{__('Send crash reports to Loopress?', 'loopress')}</strong> {CRASH_REPORT_CONTENTS}
                </p>
                <ConsentButtons disabled={isPending} onAnswer={setEnabled} />
            </Notice>
        </div>
    );
}
