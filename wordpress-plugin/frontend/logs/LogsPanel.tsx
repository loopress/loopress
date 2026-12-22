import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Notice, SelectControl, TextControl, ToggleControl } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { Pill, ResourceSection, Row, Section, Table } from '../ui';
import { CELL, MONO, MUTED } from '../helpers';
import { parseProfileLine, summarize, traffic, type Total, type Traffic } from './profile';

type LogSource = { id: string; path: string; size: number };
type LogsResponse = { sources: LogSource[]; source: string | null; lines: string[]; profiling: boolean };

// The plugin's own API (wp-admin's tabs, the CLI, this tab refreshing itself), not the site's
// routes: those live under loopress-api/, the code this tab is for.
const LOOPRESS_OWN_REQUEST = '"uri":"/wp-json/loopress/';

// Plenty to scroll through, few enough for the DOM: the filter reaches the rest.
const SHOWN_LINES = 300;

function megabytes(bytes: number): string {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// perRequest: the endpoint table, which also has what only a whole request has (memory, outgoing
// calls, server errors). The code table times pieces of a request.
function TotalsTable({ title, totals, perRequest = false }: Readonly<{ title: string; totals: Total[]; perRequest?: boolean }>) {
    const columns = [title, __('Requests', 'loopress'), __('Average', 'loopress'), __('Slowest', 'loopress'), __('Queries (avg)', 'loopress')];
    if (perRequest) columns.push(__('Peak memory', 'loopress'), __('HTTP calls (avg)', 'loopress'));
    columns.push(__('Total time', 'loopress'));

    return (
        <Table columns={columns}>
            {totals.slice(0, 15).map((total) => (
                <Row key={total.key}>
                    <td style={MONO}>
                        {total.key}
                        <div style={{ marginTop: 4, fontFamily: 'inherit' }}>
                            {/* translators: %d: how many requests were logged for being slow. */}
                            {total.slow > 0 && <Pill tone="warning">{sprintf(__('slow ×%d', 'loopress'), total.slow)}</Pill>}
                            {/* translators: %d: how many requests failed with a status of 500 or more. */}
                            {total.failed > 0 && <Pill tone="error" title={__('Status 500 or more', 'loopress')}>{sprintf(__('failed ×%d', 'loopress'), total.failed)}</Pill>}
                        </div>
                    </td>
                    <td style={CELL}>{total.count}</td>
                    <td style={CELL}>{Math.round(total.totalMs / total.count)} ms</td>
                    <td style={CELL}>{Math.round(total.maxMs)} ms</td>
                    <td style={CELL}>{Math.round(total.queries / total.count)}</td>
                    {perRequest && (
                        <>
                            <td style={CELL}>{total.maxMemoryMb > 0 ? `${total.maxMemoryMb.toFixed(1)} MB` : '-'}</td>
                            <td style={CELL}>{total.httpCalls > 0 ? `${(total.httpCalls / total.count).toFixed(1)} (${Math.round(total.httpMs / total.httpCalls)} ms each)` : '0'}</td>
                        </>
                    )}
                    <td style={CELL}>{(total.totalMs / 1000).toFixed(1)} s</td>
                </Row>
            ))}
        </Table>
    );
}

function TrafficTable({ rows }: Readonly<{ rows: Traffic[] }>) {
    return (
        <Table columns={[__('Endpoint', 'loopress'), __('Requests (estimated)', 'loopress'), __('Median', 'loopress'), __('Queries (avg)', 'loopress'), __('Sampled', 'loopress')]}>
            {rows.slice(0, 15).map((row) => (
                <Row key={row.key}>
                    <td style={MONO}>{row.key}</td>
                    <td style={CELL}>{row.estimated}</td>
                    <td style={CELL}>{Math.round(row.medianMs)} ms</td>
                    <td style={CELL}>{row.queries}</td>
                    <td style={CELL}>{row.sampled}</td>
                </Row>
            ))}
        </Table>
    );
}

export function LogsPanel() {
    const [source, setSource] = useState<string | null>(null);
    const [filter, setFilter] = useState('');
    const [hideLoopress, setHideLoopress] = useState(true);

    const query = useQuery<LogsResponse>({
        queryKey: ['logs', source],
        queryFn: () => apiFetch<LogsResponse>(source ? `/logs?source=${encodeURIComponent(source)}` : '/logs'),
        staleTime: 10_000,
    });
    const data = query.data;
    const allLines = useMemo(() => data?.lines ?? [], [data]);
    const lines = useMemo(() => (hideLoopress ? allLines.filter((line) => !line.includes(LOOPRESS_OWN_REQUEST)) : allLines), [allLines, hideLoopress]);
    const hidden = allLines.length - lines.length;

    const requests = useMemo(() => lines.flatMap((line) => parseProfileLine(line) ?? []), [lines]);
    const profile = useMemo(() => summarize(requests), [requests]);
    const sampled = useMemo(() => traffic(requests), [requests]);
    const shown = useMemo(() => {
        const needle = filter.toLowerCase();
        return (needle ? lines.filter((line) => line.toLowerCase().includes(needle)) : lines).slice(-SHOWN_LINES).reverse();
    }, [lines, filter]);

    const current = data?.sources.find((candidate) => candidate.id === data.source);
    const refresh = (
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <ToggleControl
                __nextHasNoMarginBottom
                /* translators: %d: how many requests the filter hides. */
                label={hidden > 0 ? sprintf(__('Hide Loopress requests (%d hidden)', 'loopress'), hidden) : __('Hide Loopress requests', 'loopress')}
                checked={hideLoopress}
                onChange={setHideLoopress}
            />
            <Button variant="secondary" size="compact" onClick={() => void query.refetch()}>{__('Refresh', 'loopress')}</Button>
        </div>
    );

    return (
        <>
            <Section
                title={__('Slow and failed requests', 'loopress')}
                description={__('Requests the profiler logged as slow or failed (status 500 or more), summed up from the end of the log below. Endpoint times include WordPress and every plugin, code times are Loopress code only.', 'loopress')}
                actions={refresh}
            >
                {data && !data.profiling && (
                    <Notice status="info" isDismissible={false}>
                        {createInterpolateElement(
                            __('Profiling is off. Add <code>define( \'LOOPRESS_PROFILE\', 200 );</code> to wp-config.php to log every request slower than 200 ms, and every failed one.', 'loopress'),
                            { code: <code /> },
                        )}
                    </Notice>
                )}
                {profile.byEndpoint.length === 0
                    ? <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>{__('No slow or failed request in this log.', 'loopress')}</p>
                    : (
                        <>
                            <TotalsTable title={__('Endpoint', 'loopress')} totals={profile.byEndpoint} perRequest />
                            <div style={{ height: 16 }} />
                            <TotalsTable title={__('Code', 'loopress')} totals={profile.byCode} />
                        </>
                    )}
            </Section>

            {data?.profiling && (
                <Section
                    title={__('Traffic (sampled)', 'loopress')}
                    description={__('A random share of all requests, slow or not: the request counts are estimates, the median is what a typical request costs.', 'loopress')}
                >
                    {sampled.length === 0
                        ? (
                            <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>
                                {createInterpolateElement(
                                    __('No sampled request yet. The share of requests sampled is set in the <a>Settings</a> tab.', 'loopress'),
                                    { a: <a href="#settings" /> },
                                )}
                            </p>
                        )
                        : <TrafficTable rows={sampled} />}
                </Section>
            )}

            <ResourceSection
                title={__('Log', 'loopress')}
                description={current && sprintf(
                    /* translators: 1: the log file path, 2: its size. */
                    __('%1$s, %2$s. Newest first, from the last 512 KB.', 'loopress'),
                    current.path,
                    megabytes(current.size),
                )}
                query={query}
                onRetry={() => void query.refetch()}
                isEmpty={(data?.sources.length ?? 0) === 0}
                errorText={__('Failed to load the logs.', 'loopress')}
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
                        placeholder="Loopress profile, Fatal, loopress-api..."
                        __next40pxDefaultSize
                        __nextHasNoMarginBottom
                    />
                </div>
                <pre style={{ maxHeight: 480, overflow: 'auto', background: '#f6f7f7', padding: 12, fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}>
                    {shown.length > 0 ? shown.join('\n') : __('No matching line.', 'loopress')}
                </pre>
            </ResourceSection>
        </>
    );
}
