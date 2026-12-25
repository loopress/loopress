import { useQuery } from '@tanstack/react-query';
import { Notice } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import type { AuditResult } from '../types';

// One block per kind, one row per finding: a stack of separate red boxes reads as a wall.
const ROWS = { display: 'grid', gap: 12 } as const;
const DIVIDED = { borderTop: '1px solid rgba(0, 0, 0, .12)', paddingTop: 12 } as const;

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

    const advisoryCount = advisoryEntries.reduce((sum, [, list]) => sum + list.length, 0);

    return (
        <div style={{ marginBottom: 20, display: 'grid', gap: 12 }}>
            {advisoryCount > 0 && (
                <Notice status="error" isDismissible={false}>
                    <strong>{/* translators: %d: how many security advisories were found. */ sprintf(_n('%d security advisory', '%d security advisories', advisoryCount, 'loopress'), advisoryCount)}</strong>
                    <div style={{ ...ROWS, marginTop: 12 }}>
                        {advisoryEntries.map(([packageName, list], i) => (
                            <div key={packageName} style={i > 0 ? DIVIDED : undefined}>
                                <code>{packageName}</code>
                                {list.map((advisory) => (
                                    <div key={advisory.advisoryId} style={{ marginTop: 8 }}>
                                        <p style={{ margin: 0, fontSize: 13 }}>
                                            {advisory.title}
                                            {advisory.cve && (
                                                <span style={{ marginInlineStart: 8, fontSize: 11, color: '#cc1818', fontWeight: 600 }}>
                                                    {advisory.cve}
                                                </span>
                                            )}
                                        </p>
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
                                    </div>
                                ))}
                            </div>
                        ))}
                    </div>
                </Notice>
            )}

            {abandonedEntries.length > 0 && (
                <Notice status="warning" isDismissible={false}>
                    <div style={ROWS}>
                        {abandonedEntries.map(([packageName, replacement], i) => (
                            <div key={packageName} style={i > 0 ? DIVIDED : undefined}>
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
                            </div>
                        ))}
                    </div>
                </Notice>
            )}
        </div>
    );
}
