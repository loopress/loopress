import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, SelectControl } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch, ApiError } from '../api';
import { ErrorNotice } from '../ui';
import { errorText } from '../helpers';

// locked: LOOPRESS_PROFILE is defined in wp-config.php, and wins over the option.
type ThresholdResponse = { threshold: number | 'off'; locked: boolean };

const THRESHOLDS = [
    { value: '500', label: __('500 ms (default)', 'loopress') },
    { value: '1000', label: __('1 s', 'loopress') },
    { value: '2000', label: __('2 s', 'loopress') },
    { value: 'off', label: __('Off: log nothing', 'loopress') },
];

// Turns the request profiler on and off: off stops the failed and sampled requests too.
export function Threshold() {
    const queryClient = useQueryClient();

    const { data, isError, error: loadError, refetch } = useQuery<ThresholdResponse>({
        queryKey: ['profile-threshold'],
        queryFn: () => apiFetch<ThresholdResponse>('/logs/threshold'),
    });

    const { mutate: setThreshold, isPending, error } = useMutation({
        mutationFn: (threshold: number | 'off') => apiFetch<ThresholdResponse>('/logs/threshold', {
            method: 'PUT',
            body: JSON.stringify({ threshold }),
        }),
        onSuccess: (saved) => {
            queryClient.setQueryData(['profile-threshold'], saved);
            // The Performance tab says whether profiling is on.
            void queryClient.invalidateQueries({ queryKey: ['performance'] });
            void queryClient.invalidateQueries({ queryKey: ['logs'] });
            // So does the Console setting.
            void queryClient.invalidateQueries({ queryKey: ['site-report'] });
        },
    });

    const current = String(data?.threshold ?? '');
    const known = THRESHOLDS.some((threshold) => threshold.value === current) || current === '';

    return (
        <div style={{ maxWidth: 640, marginBottom: 16 }}>
            {error instanceof ApiError && <Notice status="error" isDismissible={false}>{error.message}</Notice>}
            {isError && <ErrorNotice message={errorText(loadError, __('Failed to load the request profiling threshold.', 'loopress'))} onRetry={() => void refetch()} />}
            <SelectControl
                label={__('Log requests slower than', 'loopress')}
                value={current}
                /* translators: %s: a number of milliseconds. */
                options={known ? THRESHOLDS : [...THRESHOLDS, { value: current, label: sprintf(__('%s ms', 'loopress'), current) }]}
                disabled={!data || data.locked || isPending}
                onChange={(value) => setThreshold(value === 'off' ? value : Number(value))}
                help={data?.locked
                    ? __('Set in wp-config.php (LOOPRESS_PROFILE): remove that line to change it here.', 'loopress')
                    : __('Failed requests (status 500 or more) are logged too. Off stops everything, the sampled requests included, and keeps the existing logs.', 'loopress')}
                __next40pxDefaultSize
                __nextHasNoMarginBottom
            />
        </div>
    );
}
