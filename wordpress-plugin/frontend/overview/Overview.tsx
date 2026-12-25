import { useQuery } from '@tanstack/react-query';
import { Card, CardBody, CardHeader, Notice } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { CopyButton, ErrorNotice, Pill, Row, Section, Skeleton, Table } from '../ui';
import { asList, CELL, MUTED, NOT_TRACKED, rollbackCommand, timeAgo } from '../helpers';
import type { PushEntry, PushedResource, PushSummary } from '../types';

const RECENT = 10;

function who(entry: PushEntry): string {
    /* translators: 1: the WordPress user, 2: the name of the application password used. */
    return entry.appPassword ? sprintf(__('%1$s (%2$s)', 'loopress'), entry.user, entry.appPassword) : entry.user;
}

function Status({ resource }: Readonly<{ resource: PushedResource }>) {
    if (resource.drift === null) {
        return <Pill title={NOT_TRACKED}>{__('Not tracked', 'loopress')}</Pill>;
    }
    return resource.drift
        ? <Pill tone="warning" title={__('Changed outside Loopress since the last push', 'loopress')}>{__('Changed since', 'loopress')}</Pill>
        : <Pill>{__('Unchanged', 'loopress')}</Pill>;
}

// Shown until the first push: the commands to get there, with this site's URL ready to paste.
function ConnectCli() {
    const siteUrl = window.loopressData?.siteUrl ?? '';
    const commands = ['npm install -g @loopress/cli', 'lps project config', 'lps init', 'lps pull'].join('\n');

    return (
        <Card>
            <CardHeader><h2 style={{ margin: 0, fontSize: 14 }}>{__('Connect your repository', 'loopress')}</h2></CardHeader>
            <CardBody>
                <p style={{ marginTop: 0, fontSize: 13 }}>
                    {__('Nothing has been pushed to this site yet. Install the Loopress CLI, then point it at this site:', 'loopress')}
                </p>
                <pre dir="ltr" style={{
                    background: '#1e1e1e', color: '#d4d4d4', padding: '10px 14px', borderRadius: 4,
                    fontSize: 12, lineHeight: 1.8, margin: 0, whiteSpace: 'pre-wrap',
                }}>
                    {commands}
                </pre>
                <p style={{ fontSize: 13, marginBottom: 0 }}>
                    {createInterpolateElement(
                        __('<code>lps pull</code> also lists the installed plugins, so the WordPress user it connects as needs the permission to view them (<code>activate_plugins</code>, which administrators have). Without it, the pull is refused with a 403 even when the credentials are right.', 'loopress'),
                        { code: <code /> },
                    )}
                </p>
                {siteUrl && (
                    <p style={{ fontSize: 13, marginBottom: 0 }}>
                        {createInterpolateElement(
                            __('When <code>lps project config</code> asks for the WordPress URL, enter <url/>', 'loopress'),
                            { code: <code />, url: <code>{siteUrl}</code> },
                        )}
                        <CopyButton label={__('Copy URL', 'loopress')} text={siteUrl} />
                    </p>
                )}
            </CardBody>
        </Card>
    );
}

// The banner names a few resources, the table below lists them all: on a phone, a dozen
// labels would push the whole page below the fold.
const MAX_DRIFTED_NAMES = 3;

function driftedNames(labels: string[]): string {
    if (labels.length <= MAX_DRIFTED_NAMES) return labels.join(', ');
    const more = labels.length - MAX_DRIFTED_NAMES;
    /* translators: 1: the first resource names, e.g. "Menus, ACF, Forms", 2: how many more. */
    return sprintf(_n('%1$s and %2$d more', '%1$s and %2$d more', more, 'loopress'), labels.slice(0, MAX_DRIFTED_NAMES).join(', '), more);
}

export function Overview() {
    const { data, isPending, isError, error, refetch } = useQuery<PushSummary>({
        queryKey: ['pushes'],
        queryFn: () => apiFetch<PushSummary>('/pushes'),
        staleTime: 30_000,
    });

    if (isPending) return <Skeleton />;
    /* translators: %s: the error message, without its final period. */
    if (isError) return <ErrorNotice message={sprintf(__('Could not load the push history: %s.', 'loopress'), error.message.replace(/\.$/, ''))} onRetry={() => void refetch()} />;

    const resources = asList(data.resources);
    const entries = asList(data.entries);
    if (resources.length === 0) return <ConnectCli />;

    const drifted = resources.filter((resource) => resource.drift);

    return (
        <>
            {drifted.length > 0 && (
                <div style={{ marginBottom: 20 }}>
                    <Notice status="warning" isDismissible={false}>
                        {createInterpolateElement(
                            sprintf(
                                /* translators: %s: the changed resources, e.g. "Menus and ACF". */
                                __('%s changed on this site since the last push, outside the CLI. Run <code>lps diff</code> to see what, then pull to keep the change, push to undo it, or put back the version before the last push with <rollback/>.', 'loopress'),
                                driftedNames(drifted.map((resource) => resource.label)),
                            ),
                            { code: <code />, rollback: <code>{drifted.length === 1 && drifted[0] ? rollbackCommand(drifted[0].command) : 'lps <resource> rollback'}</code> },
                        )}
                    </Notice>
                </div>
            )}

            <Section title={__('Pushed from your repository', 'loopress')}>
                <Table columns={[__('What', 'loopress'), __('Last push', 'loopress'), __('Status', 'loopress')]}>
                    {resources.map((resource) => (
                        <Row key={resource.resource}>
                            <td style={CELL}>
                                <strong>{resource.label}</strong>
                                <div style={{ color: MUTED, fontSize: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
                                    <code>{resource.command}</code>
                                    <span>{createInterpolateElement(__('Undo with <rollback/>', 'loopress'), { rollback: <code>{rollbackCommand(resource.command)}</code> })}</span>
                                </div>
                            </td>
                            <td style={CELL} title={resource.lastPush.at}>
                                {timeAgo(resource.lastPush.at)}
                                <div style={{ color: MUTED, fontSize: 12 }}>{/* translators: %s: who pushed. */ sprintf(__('by %s', 'loopress'), who(resource.lastPush))}</div>
                            </td>
                            <td style={CELL}><Status resource={resource} /></td>
                        </Row>
                    ))}
                </Table>
            </Section>

            <Section title={__('Recent pushes', 'loopress')}>
                <Table columns={[__('What', 'loopress'), __('When', 'loopress'), __('By', 'loopress')]}>
                    {entries.slice(0, RECENT).map((entry) => (
                        <Row key={`${entry.at}-${entry.resource}`}>
                            <td style={CELL}><strong>{entry.label}</strong></td>
                            <td style={CELL} title={entry.at}>{timeAgo(entry.at)}</td>
                            <td style={{ ...CELL, color: MUTED }}>{who(entry)}</td>
                        </Row>
                    ))}
                </Table>
            </Section>

        </>
    );
}
