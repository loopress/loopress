import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Notice, Spinner } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import type { Diagnostics } from '../types';

export function DiagnosticsBanner() {
    const queryClient = useQueryClient();

    const { data: diagnostics, isError } = useQuery<Diagnostics>({
        queryKey: ['diagnostics'],
        queryFn: () => apiFetch<Diagnostics>('/composer/diagnostics'),
        staleTime: 60_000,
    });

    const { mutate: fixPlatform, isPending: fixing } = useMutation({
        mutationFn: () => apiFetch('/composer/fix-platform', { method: 'POST' }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['diagnostics'] }),
    });

    if (isError) return null;
    // Nothing while loading either: this usually renders nothing, a skeleton would only jump.
    if (!diagnostics) return null;

    // Quiet when healthy: the same checks are listed as passed in Tools > Site Health.
    if (!diagnostics.issues.length) return null;

    const canFix = window.loopressData?.composerWritable !== false;

    return (
        <div style={{ marginBottom: 20 }}>
            {diagnostics.issues.map((issue) => {
                const isPlatformIssue = issue.code === 'platform_php_missing' || issue.code === 'platform_php_mismatch';

                return (
                    <Notice key={issue.code} status="warning" isDismissible={false}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                            <div>
                                <strong>{isPlatformIssue ? __('Platform issue detected', 'loopress') : __('Diagnostics issue detected', 'loopress')}</strong>
                                <p style={{ margin: '4px 0 0', fontSize: 13 }}>{issue.message}</p>
                                {isPlatformIssue && (
                                    <p style={{ margin: '4px 0 0', fontSize: 12, color: '#666' }}>
                                        {/* translators: %s: a PHP version. */ sprintf(__('Running PHP %s', 'loopress'), diagnostics.php_version)}
                                        {/* translators: %s: a PHP version. */ diagnostics.platform_php ? sprintf(__(' (composer.json declares %s)', 'loopress'), diagnostics.platform_php) : ''}
                                    </p>
                                )}
                            </div>
                            {isPlatformIssue && canFix && (
                                <Button
                                    variant="secondary"
                                    size="small"
                                    disabled={fixing}
                                    onClick={() => fixPlatform()}
                                    style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                                >
                                    {fixing ? <><Spinner /> {__('Fixing…', 'loopress')}</> : /* translators: %s: a PHP version. */ sprintf(__('Set to PHP %s', 'loopress'), diagnostics.php_version)}
                                </Button>
                            )}
                        </div>
                    </Notice>
                );
            })}
        </div>
    );
}
