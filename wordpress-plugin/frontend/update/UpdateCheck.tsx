import { useMutation } from '@tanstack/react-query';
import { Button } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { MUTED } from '../helpers';
import type { UpdateStatus } from '../types';

// Full edition only (rendered from App.tsx, never from the shared AppShell): Loopress Light
// updates through wordpress.org and must not carry an update check of its own.
function result(status: UpdateStatus | undefined, failed: boolean): React.ReactNode {
    if (failed) return <span style={{ color: '#cc1818' }}>{__('Check failed, try again later', 'loopress')}</span>;
    if (!status) return null;
    if (status.update_available) {
        return (
            <>
                <span>{/* translators: %s: a version number. */ sprintf(__('Version %s available', 'loopress'), status.latest_version ?? '')}</span>
                <Button variant="primary" size="small" href="plugins.php">{__('Update', 'loopress')}</Button>
            </>
        );
    }
    if (status.php_too_old) {
        return (
            <span style={{ color: '#cc1818' }}>
                {/* translators: 1: a version number. 2: a PHP version, e.g. 8.3. */ sprintf(__('Version %1$s needs PHP %2$s or newer, ask your host to upgrade PHP', 'loopress'), status.latest_version ?? '', status.requires_php ?? '')}
            </span>
        );
    }
    // No version at all: GitHub unreachable or rate limited, not "up to date".
    if (!status.latest_version) return <span style={{ color: '#cc1818' }}>{__("Couldn't reach GitHub, try again later", 'loopress')}</span>;
    return <span style={{ color: MUTED }}>{__('Up to date', 'loopress')}</span>;
}

export function UpdateCheck() {
    const { mutate: check, isPending, data, isError } = useMutation<UpdateStatus>({
        mutationFn: () => apiFetch<UpdateStatus>('/update/check', { method: 'POST' }),
    });

    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <span aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {!isPending && result(data, isError)}
            </span>
            <Button variant="secondary" size="small" isBusy={isPending} disabled={isPending} onClick={() => check()}>
                {isPending ? __('Checking…', 'loopress') : __('Check for updates', 'loopress')}
            </Button>
        </div>
    );
}
