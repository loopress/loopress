import { useQuery } from '@tanstack/react-query';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { CopyButton, Pill, ResourceSection, Row, Table } from '../ui';
import { asList, CELL, errorText, MONO, MUTED, timeAgo } from '../helpers';
import type { RemoteApp } from '../types';
import { AppsDiagnosticsBanner } from './AppsDiagnosticsBanner';

// Mirrors the CLI's own formatter in cli/src/commands/app/list.ts. Units stay as they are, like the CLI's.
function humanBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

// Read-only view of the single-page apps pushed to this site, same lane as the REST routes
// section: the CLI (`lps app push`) is the source of truth, this panel just reports what landed.
export function AppsPanel() {
    const query = useQuery<RemoteApp[]>({
        queryKey: ['apps'],
        queryFn: () => apiFetch<RemoteApp[]>('/apps'),
        staleTime: 30_000,
    });
    const apps = asList(query.data);

    return (
        <ResourceSection
            title={__('Single-page apps', 'loopress')}
            alert={<AppsDiagnosticsBanner />}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={apps.length === 0}
            errorText={errorText(query.error, __('Failed to load apps.', 'loopress'))}
            empty={createInterpolateElement(__('No apps pushed yet. Push a built bundle with <code>lps app push</code>.', 'loopress'), { code: <code /> })}
        >
            <Table columns={[__('App', 'loopress'), __('Build', 'loopress'), __('Files', 'loopress'), __('Pushed', 'loopress')]}>
                {apps.map((app) => {
                    const shortcode = `[loopress_app name="${app.name}"]`;
                    return (
                        <Row key={app.name}>
                            <td style={CELL}>
                                <strong>{app.name}</strong>
                                {!app.committed && <Pill tone="error">{__('Uploaded, not committed', 'loopress')}</Pill>}
                                <div style={{ ...MONO, padding: 0, marginTop: 4, fontSize: 12 }}>
                                    <span>{shortcode}</span>
                                    <CopyButton label={__('Copy shortcode', 'loopress')} text={shortcode} />
                                </div>
                            </td>
                            <td style={{ ...CELL, fontFamily: 'monospace' }}>{app.buildId ?? __('(pending)', 'loopress')}</td>
                            <td style={CELL}>
                                {app.committed ? /* translators: 1: the number of files, 2: their total size, e.g. "12 KB". */ sprintf(__('%1$s (%2$s)', 'loopress'), String(app.fileCount), humanBytes(app.totalBytes)) : __('(pending)', 'loopress')}
                            </td>
                            <td style={{ ...CELL, color: MUTED }} title={app.deployedAt ?? undefined}>
                                {app.deployedAt ? timeAgo(app.deployedAt) : ''}
                            </td>
                        </Row>
                    );
                })}
            </Table>
        </ResourceSection>
    );
}
