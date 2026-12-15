import { useQuery } from '@tanstack/react-query';
import { Button, Dropdown } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { CopyButton, Pill, ResourceSection, Row, SourceDrawer, Table } from '../ui';
import { asList, CELL, MONO } from '../helpers';
import { ApiNamespaceSettings } from './ApiNamespaceSettings';
import type { ApiFile, ApiNamespace } from '../types';

// Kept in sync with the plugin's own default (Loopress\Api\ApiNamespace::DEFAULT); only used
// until the /api-namespace query below resolves, or if it errors.
const DEFAULT_NAMESPACE = 'loopress-api/v1';

export function ApiRoutes() {
    const query = useQuery<ApiFile[]>({
        queryKey: ['api-files'],
        queryFn: () => apiFetch<ApiFile[]>('/api-files'),
        staleTime: 30_000,
    });
    const files = asList(query.data);

    const { data: namespaceData } = useQuery<ApiNamespace>({
        queryKey: ['api-namespace'],
        queryFn: () => apiFetch<ApiNamespace>('/api-namespace'),
    });
    const namespace = namespaceData?.namespace ?? DEFAULT_NAMESPACE;
    const restUrl = window.loopressData?.restUrl ?? '';

    return (
        <ResourceSection
<<<<<<< Updated upstream
            title={__('REST routes', 'loopress')}
=======
            title="REST routes"
>>>>>>> Stashed changes
            actions={(
                <Dropdown
                    popoverProps={{ placement: 'bottom-end' }}
                    renderToggle={({ isOpen, onToggle }) => (
                        <Button icon="admin-generic" label={__('Routes namespace', 'loopress')} size="small" onClick={onToggle} aria-expanded={isOpen} />
                    )}
                    renderContent={() => <div style={{ padding: 16, width: 'min(360px, calc(100vw - 80px))', maxWidth: '100%' }}><ApiNamespaceSettings /></div>}
                />
            )}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={files.length === 0}
<<<<<<< Updated upstream
            errorText={__('Failed to load REST routes.', 'loopress')}
            empty={createInterpolateElement(__('No REST route files pushed yet. Push some with <code>lps route push</code>.', 'loopress'), { code: <code /> })}
=======
            errorText="Failed to load REST routes."
            empty={<>No REST route files uploaded yet. Push some with <code>lps route push</code>.</>}
>>>>>>> Stashed changes
        >
            <Table columns={[__('File', 'loopress'), __('Route', 'loopress')]}>
                {files.map((file) => (
                    <Row key={file.filename}>
                        <td style={CELL}>
                            <strong>{file.filename}.php</strong>
                            {file.public && (
                                <Pill tone="danger" title={__('Declares #[Permission(public: true)]: runs for anyone, no authentication', 'loopress')}>
                                    {__('Public', 'loopress')}
                                </Pill>
                            )}
                            {file.error && <Pill tone="error">{__('Failed to load', 'loopress')}</Pill>}
                            {file.error && <div style={{ marginTop: 4, fontSize: 12, color: '#991b1b' }}>{file.error}</div>}
                            <div><SourceDrawer title={`${file.filename}.php`} content={file.content} /></div>
                        </td>
                        <td style={MONO}>
                            <span>{namespace}/{file.filename}</span>
                            {restUrl && <CopyButton label={__('Copy URL', 'loopress')} text={`${restUrl}${namespace}/${file.filename}`} />}
                        </td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}
