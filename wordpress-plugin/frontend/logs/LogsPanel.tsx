import { useMemo, useState } from 'react';
import { Button, SelectControl, TextControl } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { ResourceSection } from '../ui';
import { errorText } from '../helpers';
import { useLog } from './useLog';

// Plenty to scroll through, few enough for the DOM: the filter reaches the rest.
const SHOWN_LINES = 300;

function megabytes(bytes: number): string {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// The log files as they are. The Performance tab sums the profile logs up.
export function LogsPanel() {
    const [source, setSource] = useState<string | null>(null);
    const [filter, setFilter] = useState('');

    const query = useLog(source);
    const data = query.data;
    const shown = useMemo(() => {
        const needle = filter.toLowerCase();
        const lines = data?.lines ?? [];
        return (needle ? lines.filter((line) => line.toLowerCase().includes(needle)) : lines).slice(-SHOWN_LINES).reverse();
    }, [data, filter]);
    const current = data?.sources.find((candidate) => candidate.id === data.source);

    return (
        <ResourceSection
            title={__('Log files', 'loopress')}
            actions={<Button variant="secondary" size="compact" onClick={() => void query.refetch()}>{__('Refresh', 'loopress')}</Button>}
            description={current && sprintf(
                /* translators: 1: the log file path, 2: its size. */
                __('%1$s, %2$s. Newest first, from the last 512 KB.', 'loopress'),
                current.path,
                megabytes(current.size),
            )}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={(data?.sources.length ?? 0) === 0}
            errorText={errorText(query.error, __('Failed to load the logs.', 'loopress'))}
            empty={__('No readable PHP log on this site. Turn on WP_DEBUG_LOG in wp-config.php to get one.', 'loopress')}
        >
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', marginBottom: 12 }}>
                {(data?.sources.length ?? 0) > 1 && (
                    <SelectControl
                        label={__('File', 'loopress')}
                        value={data?.source ?? ''}
                        options={(data?.sources ?? []).map((candidate) => ({ value: candidate.id, label: candidate.path }))}
                        onChange={setSource}
                        __next40pxDefaultSize
                        __nextHasNoMarginBottom
                    />
                )}
                <TextControl
                    label={__('Filter', 'loopress')}
                    value={filter}
                    onChange={setFilter}
                    placeholder="Fatal, loopress-api, slow..."
                    __next40pxDefaultSize
                    __nextHasNoMarginBottom
                />
            </div>
            <pre dir="ltr" style={{ maxHeight: 480, overflow: 'auto', background: '#f6f7f7', padding: 12, fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}>
                {shown.length > 0 ? shown.join('\n') : __('No matching line.', 'loopress')}
            </pre>
        </ResourceSection>
    );
}
