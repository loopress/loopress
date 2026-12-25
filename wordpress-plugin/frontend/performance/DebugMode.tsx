import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Notice, ToggleControl } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch, ApiError } from '../api';

// until: a Unix timestamp, null when off. secondsLeft: the same, whatever this browser's clock says. locked: the site defines SAVEQUERIES itself, timed: to true.
export type DebugState = { until: number | null; secondsLeft: number | null; locked: boolean; timed: boolean };

function help(debug: DebugState): string {
    if (debug.locked) {
        return debug.timed
            ? __('Queries are already timed: SAVEQUERIES is on, in wp-config.php or by another plugin.', 'loopress')
            : __('SAVEQUERIES is set to false in wp-config.php: remove that line to use debug mode.', 'loopress');
    }
    if (debug.until !== null) {
        /* translators: %s: a time of day. */
        return sprintf(__('On until %s, then it turns itself off. Requests are slower meanwhile.', 'loopress'), new Date(debug.until * 1000).toLocaleTimeString());
    }
    return __('Times each SQL query and says which code runs it, for 15 minutes. Slows every request a little.', 'loopress');
}

export function DebugMode({ debug }: Readonly<{ debug: DebugState }>) {
    const queryClient = useQueryClient();
    const { mutate, isPending, error } = useMutation({
        mutationFn: (enabled: boolean) => apiFetch<DebugState>('/logs/debug', { method: 'PUT', body: JSON.stringify({ enabled }) }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['performance'] }),
    });

    // Debug mode ends on the server: ask again then, or the toggle would stay on.
    useEffect(() => {
        if (debug.secondsLeft === null) return;
        const timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: ['performance'] }), (debug.secondsLeft + 1) * 1000);
        return () => clearTimeout(timer);
    }, [debug, queryClient]);

    return (
        <div style={{ marginBottom: 16 }}>
            {error instanceof ApiError && <Notice status="error" isDismissible={false}>{error.message}</Notice>}
            <ToggleControl
                __nextHasNoMarginBottom
                label={__('Debug mode', 'loopress')}
                help={help(debug)}
                checked={debug.locked ? debug.timed : debug.until !== null}
                disabled={debug.locked || isPending}
                onChange={(enabled) => mutate(enabled)}
            />
        </div>
    );
}
