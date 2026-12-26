import { useState } from 'react';
import { Button, Notice, ToggleControl } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { ErrorNotice, Pill, Row, Section, SettingsGear, Skeleton, Table } from '../ui';
import { CELL, errorText, MONO, MUTED } from '../helpers';
import { DebugMode } from './DebugMode';
import type { ErrorTotal, Performance, ProfiledHost, QueryTotal, Total, Traffic } from './types';
import { usePerformance } from './usePerformance';
import { SampleRate } from './SampleRate';

function Period({ range }: Readonly<{ range: Performance['periods']['slow'] }>) {
    if (range === null) return null;
    return (
        <p style={{ color: MUTED, fontSize: 13, marginTop: 0 }}>
            {/* translators: 1: date and time of the first request counted, 2: of the last one. */}
            {sprintf(__('From %1$s to %2$s.', 'loopress'), new Date(range.from).toLocaleString(), new Date(range.to).toLocaleString())}
        </p>
    );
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
                            {/* translators: %d: how many times this code ended the request instead of returning. */}
                            {total.interrupted > 0 && <Pill title={__('Never returned: exit, timeout or fatal error', 'loopress')}>{sprintf(__('interrupted ×%d', 'loopress'), total.interrupted)}</Pill>}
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
        <Table columns={[__('Endpoint', 'loopress'), __('Share of SQL queries', 'loopress'), __('SQL queries (estimated)', 'loopress'), __('Requests (estimated)', 'loopress'), __('Median', 'loopress'), __('Queries (avg)', 'loopress'), __('Sampled', 'loopress')]}>
            {rows.slice(0, 15).map((row) => (
                <Row key={row.key}>
                    <td style={MONO}>{row.key}</td>
                    <td style={CELL}>{Math.round(row.queryShare * 100)}%</td>
                    <td style={CELL}>{row.estimatedQueries}</td>
                    <td style={CELL}>{row.estimated}</td>
                    <td style={CELL}>{Math.round(row.medianMs)} ms</td>
                    <td style={CELL}>{row.queries}</td>
                    <td style={CELL}>{row.sampled}</td>
                </Row>
            ))}
        </Table>
    );
}

function QueriesTable({ rows }: Readonly<{ rows: QueryTotal[] }>) {
    return (
        <Table columns={[__('SQL query', 'loopress'), __('Endpoint', 'loopress'), __('Runs per request', 'loopress'), __('Average time', 'loopress'), __('Requests', 'loopress')]}>
            {rows.slice(0, 15).map((row) => (
                <Row key={row.key}>
                    <td style={{ ...MONO, wordBreak: 'break-word' }}>
                        {row.query}
                        {row.caller && <div style={{ color: MUTED, marginTop: 4 }}>{row.caller}</div>}
                    </td>
                    <td style={MONO}>{row.endpoint}</td>
                    <td style={CELL}>{(row.count / row.requests).toFixed(1)}</td>
                    <td style={CELL}>{row.timed > 0 ? `${(row.ms / row.timed).toFixed(1)} ms` : '-'}</td>
                    <td style={CELL}>{row.requests}</td>
                </Row>
            ))}
        </Table>
    );
}

function ErrorsTable({ rows }: Readonly<{ rows: ErrorTotal[] }>) {
    return (
        <Table columns={[__('Error', 'loopress'), __('File and line', 'loopress'), __('Code', 'loopress'), __('Seen', 'loopress'), __('Last seen', 'loopress')]}>
            {rows.slice(0, 15).map((row) => (
                <Row key={row.key}>
                    <td style={{ ...MONO, wordBreak: 'break-word' }}>{row.type}</td>
                    <td style={{ ...MONO, wordBreak: 'break-word' }}>{row.line === null ? row.file : `${row.file}:${row.line}`}</td>
                    <td style={MONO}>{row.label ?? '-'}</td>
                    {/* translators: %d: how many times the error was logged. */}
                    <td style={CELL}>{sprintf(_n('at least %d time', 'at least %d times', row.count, 'loopress'), row.count)}</td>
                    <td style={CELL}>{row.last === null ? '-' : new Date(row.last).toLocaleString()}</td>
                </Row>
            ))}
        </Table>
    );
}

function HostsTable({ rows }: Readonly<{ rows: ProfiledHost[] }>) {
    return (
        <Table columns={[__('Host', 'loopress'), __('Calls', 'loopress'), __('Average', 'loopress'), __('Total time', 'loopress')]}>
            {rows.slice(0, 15).map((row) => (
                <Row key={row.host}>
                    <td style={MONO}>{row.host}</td>
                    <td style={CELL}>{row.calls}</td>
                    <td style={CELL}>{Math.round(row.ms / Math.max(1, row.calls))} ms</td>
                    <td style={CELL}>{(row.ms / 1000).toFixed(1)} s</td>
                </Row>
            ))}
        </Table>
    );
}

export function PerformancePanel() {
    const [hideLoopress, setHideLoopress] = useState(true);

    const query = usePerformance(!hideLoopress);
    const data = query.data;
    const hidden = data?.hidden ?? 0;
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
                description={__('Requests logged as slow or failed (status 500 or more), summed up from the whole profile log. Endpoint times include WordPress and every plugin, code times are Loopress code only.', 'loopress')}
                actions={refresh}
            >
                {data && !data.profiling && (
                    <Notice status="info" isDismissible={false}>
                        {createInterpolateElement(
                            __('Request profiling is off, no request is logged. <a>Turn it on in Settings</a>.', 'loopress'),
                            { a: <a href="#settings" /> },
                        )}
                    </Notice>
                )}
                {query.isError && <ErrorNotice message={errorText(query.error, __('Failed to load the profile log.', 'loopress'))} onRetry={() => void query.refetch()} />}
                {query.isPending && <Skeleton />}
                {data && (data.endpoints.length === 0
                    ? <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>{__('No slow or failed request in this log.', 'loopress')}</p>
                    : (
                        <>
                            <Period range={data.periods.slow} />
                            <TotalsTable title={__('Endpoint', 'loopress')} totals={data.endpoints} perRequest />
                            <div style={{ height: 16 }} />
                            <TotalsTable title={__('Code', 'loopress')} totals={data.code} />
                        </>
                    ))}
            </Section>

            {data && data.errors.length > 0 && (
                <Section
                    title={__('Errors', 'loopress')}
                    description={__('Errors thrown while the code Loopress runs was running, and the fatal errors of the whole site, most recent first. The line is the one in your repository. The message is in the PHP log. Repeats are logged at most once a minute per file.', 'loopress')}
                >
                    <ErrorsTable rows={data.errors} />
                </Section>
            )}

            {data?.profiling && (
                <Section
                    title={__('Traffic (sampled)', 'loopress')}
                    description={__('A random share of all requests, slow or not: the counts are estimates over the period below, the median is what a typical request costs. Heaviest on the database first. Pages served from a cache never reach PHP and are not counted.', 'loopress')}
                    actions={<SettingsGear label={__('Sampled requests', 'loopress')}><SampleRate /></SettingsGear>}
                >
                    {data.traffic.length === 0
                        ? <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>{__('No sampled request yet.', 'loopress')}</p>
                        : (
                            <>
                                <Period range={data.periods.sampled} />
                                <TrafficTable rows={data.traffic} />
                            </>
                        )}
                </Section>
            )}

            {data?.profiling && (
                <Section
                    title={__('SQL queries', 'loopress')}
                    description={__('Queries that ran several times in one request, from the logged requests, with their values replaced by "?". Many runs of the same query often means a query inside a loop. Debug mode adds the slowest queries, their time and the code that runs them.', 'loopress')}
                >
                    <DebugMode debug={data.debug} />
                    {data.queries.length === 0
                        ? <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>{__('No repeated query in the logged requests.', 'loopress')}</p>
                        : <QueriesTable rows={data.queries} />}
                </Section>
            )}

            {data && data.hosts.length > 0 && (
                <Section
                    title={__('Outgoing HTTP calls', 'loopress')}
                    description={__('Calls to other servers made by WordPress, plugins and your code during the logged requests. The page waits for most of them.', 'loopress')}
                >
                    <HostsTable rows={data.hosts} />
                </Section>
            )}
        </>
    );
}
