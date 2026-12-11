import { useQuery } from '@tanstack/react-query';
import { Notice } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import type { AuditResult } from '../types';

export function AuditBanner() {
    const { data, isError } = useQuery<AuditResult>({
        queryKey: ['audit'],
        queryFn: () => apiFetch<AuditResult>('/composer/audit'),
        staleTime: 5 * 60_000,
    });

    if (isError) return null;
    // Nothing while loading either: this usually renders nothing, a skeleton would only jump.
    if (!data) return null;

    const advisoryEntries = Object.entries(data.advisories);
    const abandonedEntries = Object.entries(data.abandoned);

    // Quiet when clean: a permanent green banner is noise people learn to skip.
    if (advisoryEntries.length === 0 && abandonedEntries.length === 0) return null;

    return (
        <div style={{ marginBottom: 20 }}>
            {advisoryEntries.map(([packageName, advisories]) =>
                advisories.map((advisory) => (
                    <Notice key={advisory.advisoryId} status="error" isDismissible={false}>
                        <strong>{/* translators: %s: a Composer package name. */ sprintf(__('Security advisory: %s', 'loopress'), packageName)}</strong>
                        {advisory.cve && (
                            <span style={{ marginLeft: 8, fontSize: 11, color: '#cc1818', fontWeight: 600 }}>
                                {advisory.cve}
                            </span>
                        )}
                        <p style={{ margin: '4px 0 0', fontSize: 13 }}>{advisory.title}</p>
                        <p style={{ margin: '4px 0 0', fontSize: 12, color: '#666' }}>
                            {createInterpolateElement(
                                /* translators: %s: a Composer version constraint, shown as code. */
                                sprintf(__('Affects: <code>%s</code>', 'loopress'), advisory.affectedVersions),
                                { code: <code /> },
                            )}
                            {' · '}
                            <a href={advisory.link} target="_blank" rel="noopener noreferrer">
                                {__('More details ↗', 'loopress')}
                            </a>
                        </p>
                    </Notice>
                ))
            )}

            {abandonedEntries.map(([packageName, replacement]) => (
                <Notice key={packageName} status="warning" isDismissible={false}>
                    <strong>{/* translators: %s: a Composer package name. */ sprintf(__('Abandoned package: %s', 'loopress'), packageName)}</strong>
                    {replacement && (
                        <p style={{ margin: '4px 0 0', fontSize: 13 }}>
                            {createInterpolateElement(
                                /* translators: %s: the name of the replacement package, shown as code. */
                                sprintf(__('Suggested replacement: <code>%s</code>', 'loopress'), replacement),
                                { code: <code /> },
                            )}
                        </p>
                    )}
                </Notice>
            ))}
        </div>
    );
}
