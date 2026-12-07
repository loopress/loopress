import { useQuery } from '@tanstack/react-query';
import { Card, CardBody, CardHeader, Notice } from '@wordpress/components';
import { apiFetch } from '../api';
import { CopyButton, Pill, Row, Section, Skeleton, Table } from '../ui';
import { CELL, MUTED, NOT_TRACKED, rollbackCommand, timeAgo } from '../helpers';
import type { PushEntry, PushedResource, PushSummary } from '../types';

const RECENT = 10;

function who(entry: PushEntry): string {
    return entry.appPassword ? `${entry.user} (${entry.appPassword})` : entry.user;
}

function Status({ resource }: Readonly<{ resource: PushedResource }>) {
    if (resource.drift === null) {
        return <span style={{ color: MUTED }} title={NOT_TRACKED}>Not tracked</span>;
    }
    return resource.drift
        ? <Pill tone="warning" title="Changed outside the CLI since the last push">Changed since</Pill>
        : <Pill>In sync</Pill>;
}

// Shown until the first push: the commands to get there, with this site's URL ready to paste.
function ConnectCli() {
    const siteUrl = window.loopressData?.siteUrl ?? '';
    const commands = ['npm install -g @loopress/cli', 'lps project config', 'lps init', 'lps pull'].join('\n');

    return (
        <Card>
            <CardHeader><h2 style={{ margin: 0, fontSize: 14 }}>Connect your repository</h2></CardHeader>
            <CardBody>
                <p style={{ marginTop: 0, fontSize: 13 }}>
                    Nothing has been pushed to this site yet. Install the Loopress CLI, then point it at this site:
                </p>
                <pre style={{
                    background: '#1e1e1e', color: '#d4d4d4', padding: '10px 14px', borderRadius: 4,
                    fontSize: 12, lineHeight: 1.8, margin: 0, whiteSpace: 'pre-wrap',
                }}>
                    {commands}
                </pre>
                <p style={{ fontSize: 13, marginBottom: 0 }}>
                    <code>lps pull</code> also lists the installed plugins, so the user it connects as needs the
                    permission to view them (<code>activate_plugins</code>, which administrators have). Without it,
                    the pull is refused with a 403 even when the credentials are right.
                </p>
                {siteUrl && (
                    <p style={{ fontSize: 13, marginBottom: 0 }}>
                        When <code>lps project config</code> asks for the WordPress URL, enter <code>{siteUrl}</code>
                        <CopyButton label="Copy URL" text={siteUrl} />
                    </p>
                )}
            </CardBody>
        </Card>
    );
}

export function Overview() {
    const { data, isPending, isError } = useQuery<PushSummary>({
        queryKey: ['pushes'],
        queryFn: () => apiFetch<PushSummary>('/pushes'),
        staleTime: 30_000,
    });

    if (isPending) return <Skeleton />;
    if (isError) return <Notice status="error" isDismissible={false}>Failed to load the push history.</Notice>;
    if (data.resources.length === 0) return <ConnectCli />;

    const drifted = data.resources.filter((resource) => resource.drift);

    return (
        <>
            {drifted.length > 0 && (
                <div style={{ marginBottom: 20 }}>
                    <Notice status="warning" isDismissible={false}>
                        {drifted.map((resource) => resource.label).join(', ')} changed on this site since the last push,
                        outside the CLI. Run <code>lps diff</code> to see what, then pull to keep the change, push to undo it,
                        or put back the version before the last push with{' '}
                        <code>{drifted.length === 1 ? rollbackCommand(drifted[0].command) : 'lps <resource> rollback'}</code>.
                    </Notice>
                </div>
            )}

            <Section title="Pushed from your repository">
                <Table columns={['What', 'Last push', 'Status']}>
                    {data.resources.map((resource) => (
                        <Row key={resource.resource}>
                            <td style={CELL}>
                                <strong>{resource.label}</strong>
                                <div style={{ color: MUTED, fontSize: 12 }}><code>{resource.command}</code></div>
                                <div style={{ color: MUTED, fontSize: 12 }}>Undo with <code>{rollbackCommand(resource.command)}</code></div>
                            </td>
                            <td style={CELL} title={resource.lastPush.at}>
                                {timeAgo(resource.lastPush.at)}
                                <div style={{ color: MUTED, fontSize: 12 }}>by {who(resource.lastPush)}</div>
                            </td>
                            <td style={CELL}><Status resource={resource} /></td>
                        </Row>
                    ))}
                </Table>
            </Section>

            <Section title="Recent pushes">
                <Table columns={['What', 'When', 'By']}>
                    {data.entries.slice(0, RECENT).map((entry) => (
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
