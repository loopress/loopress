import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, SelectControl } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch, ApiError } from '../api';
import { ErrorNotice } from '../ui';
import { errorText } from '../helpers';

// current: the share drawn now, which the automatic rate changes over time.
type SampleRateResponse = { sampleRate: number | 'auto'; current: number };

const RATES = [
    { value: 'auto', label: __('Automatic (default)', 'loopress') },
    { value: '0', label: __('Off: slow and failed requests only', 'loopress') },
    { value: '0.01', label: __('1 request in 100', 'loopress') },
    { value: '0.1', label: __('1 request in 10', 'loopress') },
    { value: '1', label: __('Every request', 'loopress') },
];

// The sampled share of requests the request profiler logs on top of the slow and failed ones, read by
// the Performance tab's traffic table. Rendered twice: on the Settings tab, and in the gear popover
// of that table's card.
export function SampleRate() {
    const queryClient = useQueryClient();

    const { data, isError, error: loadError, refetch } = useQuery<SampleRateResponse>({
        queryKey: ['profile-sample-rate'],
        queryFn: () => apiFetch<SampleRateResponse>('/logs/sample-rate'),
    });

    const { mutate: setRate, isPending, error } = useMutation({
        mutationFn: (sampleRate: number | 'auto') => apiFetch<SampleRateResponse>('/logs/sample-rate', {
            method: 'PUT',
            body: JSON.stringify({ sampleRate }),
        }),
        onSuccess: (saved) => queryClient.setQueryData(['profile-sample-rate'], saved),
    });

    const current = String(data?.sampleRate ?? '');

    return (
        <div style={{ maxWidth: 640 }}>
            {error instanceof ApiError && <Notice status="error" isDismissible={false}>{error.message}</Notice>}
            {isError && <ErrorNotice message={errorText(loadError, __('Failed to load the share of requests sampled.', 'loopress'))} onRetry={() => void refetch()} />}
            <SelectControl
                label={__('Sampled requests', 'loopress')}
                value={current}
                options={RATES.some((rate) => rate.value === current) || current === '' ? RATES : [...RATES, { value: current, label: current }]}
                disabled={!data || isPending}
                onChange={(value) => setRate(value === 'auto' ? value : Number(value))}
                help={[
                    __('On top of every slow or failed request, the request profiler logs this share of all requests, to show the traffic and what a typical request costs. Each line is about 1 KB in wp-content/loopress/logs/, capped at 10 MB, apart from the slow and failed ones. Automatic starts with every request and logs fewer when the file fills up in less than a day.', 'loopress'),
                    /* translators: %s: a percentage, e.g. 12.5. */
                    data?.sampleRate === 'auto' && sprintf(__('Now: %s%% of requests.', 'loopress'), String(Number((data.current * 100).toFixed(2)))),
                ].filter(Boolean).join(' ')}
                __next40pxDefaultSize
                __nextHasNoMarginBottom
            />
        </div>
    );
}
