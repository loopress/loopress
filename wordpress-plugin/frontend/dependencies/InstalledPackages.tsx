import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Notice, Spinner } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch, ApiError } from '../api';
import { ErrorNotice, Pill, Row, Section, Skeleton, Table } from '../ui';
import { asList, CELL, errorText, MONO, MUTED } from '../helpers';
import { ComposerOutput } from './ComposerOutput';
import type { Package, OutdatedPackage, ComposerResult } from '../types';

interface ActionState {
    action: 'removed' | 'updated';
    name: string;
    output?: string | null;
    error: string | null;
}

export function InstalledPackages({ readOnly = false }: Readonly<{ readOnly?: boolean }>) {
    const queryClient = useQueryClient();
    const [actionResult, setActionResult] = useState<ActionState | null>(null);

    const { data: packagesData, isPending, isFetching, isError, error, refetch } = useQuery<Package[]>({
        queryKey: ['installed-packages'],
        queryFn: () => apiFetch<Package[]>('/composer/installed'),
        staleTime: 30_000,
    });

    const packages = asList(packagesData);

    const { data: outdatedData } = useQuery<OutdatedPackage[]>({
        queryKey: ['outdated-packages'],
        queryFn: () => apiFetch<OutdatedPackage[]>('/composer/outdated'),
        staleTime: 5 * 60_000,
    });
    const outdatedByName = new Map(asList(outdatedData).map((pkg) => [pkg.name, pkg]));

    const { mutate: removePackage, isPending: removing, variables: removingPkg } = useMutation<ComposerResult, ApiError, string>({
        mutationFn: (packageName) => apiFetch<ComposerResult>('/composer/remove', {
            method: 'POST',
            body: JSON.stringify({ package: packageName }),
        }),
        onSuccess: (data, packageName) => {
            setActionResult({ action: 'removed', name: packageName, output: data?.output, error: null });
        },
        onError: (err, packageName) => {
            setActionResult({ action: 'removed', name: packageName, output: err.output, error: err.message });
        },
        // A failed answer may still have changed the packages: read again either way.
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey: ['installed-packages'] });
            void queryClient.invalidateQueries({ queryKey: ['audit'] });
        },
    });

    const { mutate: updatePackage, isPending: updating, variables: updatingPkg } = useMutation<ComposerResult, ApiError, { name: string; version: string }>({
        mutationFn: ({ name, version }) => apiFetch<ComposerResult>('/composer/require', {
            method: 'POST',
            body: JSON.stringify({ package: name, version }),
        }),
        onSuccess: (data, { name }) => {
            setActionResult({ action: 'updated', name, output: data?.output, error: null });
        },
        onError: (err, { name }) => {
            setActionResult({ action: 'updated', name, output: err.output, error: err.message });
        },
        // A failed answer may still have changed the packages: read again either way.
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey: ['installed-packages'] });
            void queryClient.invalidateQueries({ queryKey: ['outdated-packages'] });
            void queryClient.invalidateQueries({ queryKey: ['audit'] });
        },
    });

    return (
        <Section title={__('Composer packages', 'loopress')} busy={isFetching && !isPending}>

            {isError && <ErrorNotice message={errorText(error, __('Failed to load installed packages.', 'loopress'))} onRetry={() => void refetch()} />}

            {isPending && <Skeleton />}

            {!isPending && !isError && packages.length === 0 && (
                <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>
                    {readOnly ? __('No packages installed yet.', 'loopress') : __('No packages installed yet. Search for a package to get started.', 'loopress')}
                </p>
            )}

            {packages.length > 0 && (
                <Table columns={readOnly ? [__('Package', 'loopress'), __('Version', 'loopress')] : [__('Package', 'loopress'), __('Version', 'loopress'), '']}>
                    {packages.map((pkg) => {
                        const isRemoving = removing && removingPkg === pkg.name;
                        const isUpdating = updating && updatingPkg?.name === pkg.name;
                        const update = outdatedByName.get(pkg.name);
                        return (
                            <Row key={pkg.name}>
                                <td style={CELL}><strong>{pkg.name}</strong></td>
                                <td style={{ ...MONO, whiteSpace: 'nowrap' }}>
                                    <span>{pkg.version}</span>
                                    {pkg.dev && <Pill>{__('dev', 'loopress')}</Pill>}
                                    {update && <Pill tone="warning">{/* translators: %s: the latest version of a package. */ sprintf(__('update: %s', 'loopress'), update.latest)}</Pill>}
                                </td>
                                {!readOnly && (
                                    <td style={{ ...CELL, textAlign: 'end', whiteSpace: 'nowrap' }}>
                                        {/* Update runs `composer require`, which would move a dev package into `require`. */}
                                        {update && !pkg.dev && (
                                            <Button
                                                variant="secondary"
                                                size="small"
                                                disabled={updating || removing}
                                                onClick={() => updatePackage({ name: pkg.name, version: update.latest })}
                                                style={{ marginInlineEnd: 8 }}
                                            >
                                                {isUpdating ? <Spinner /> : __('Update', 'loopress')}
                                            </Button>
                                        )}
                                        <Button
                                            variant="tertiary"
                                            isDestructive
                                            size="small"
                                            disabled={updating || removing}
                                            onClick={() => {
                                                // Native confirm(), like WordPress core's own delete prompts.
                                                if (window.confirm(/* translators: %s: a Composer package name. */ sprintf(__('Remove %s? Code that uses it will stop working.', 'loopress'), pkg.name))) {
                                                    removePackage(pkg.name);
                                                }
                                            }}
                                        >
                                            {isRemoving ? <Spinner /> : __('Remove', 'loopress')}
                                        </Button>
                                    </td>
                                )}
                            </Row>
                        );
                    })}
                </Table>
            )}

            {actionResult && (
                <div style={{ marginTop: 12 }}>
                    <Notice
                        status={actionResult.error ? 'error' : 'success'}
                        isDismissible={true}
                        onRemove={() => setActionResult(null)}
                    >
                        {actionMessage(actionResult)}
                    </Notice>
                    <ComposerOutput output={actionResult.output} />
                </div>
            )}
        </Section>
    );
}

function actionMessage(result: ActionState): string {
    if (result.action === 'removed') {
        /* translators: 1: a Composer package name, 2: the error message. */
        if (result.error) return sprintf(__('Failed to remove %1$s: %2$s', 'loopress'), result.name, result.error);
        /* translators: %s: a Composer package name. */
        return sprintf(__('%s removed.', 'loopress'), result.name);
    }
    /* translators: 1: a Composer package name, 2: the error message. */
    if (result.error) return sprintf(__('Failed to update %1$s: %2$s', 'loopress'), result.name, result.error);
    /* translators: %s: a Composer package name. */
    return sprintf(__('%s updated.', 'loopress'), result.name);
}
