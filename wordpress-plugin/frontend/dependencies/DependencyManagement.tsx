import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Notice, Spinner } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch, ApiError } from '../api';
import { MUTED } from '../helpers';
import { Section } from '../ui';
import { AuditBanner } from './AuditBanner';
import { ComposerOutput } from './ComposerOutput';
import { DiagnosticsBanner } from './DiagnosticsBanner';
import { PackageSearch } from './PackageSearch';
import { InstalledPackages } from './InstalledPackages';
import type { ComposerResult } from '../types';

export function DependencyManagement() {
    const queryClient = useQueryClient();
    const [installedName, setInstalledName] = useState('');
    // Outside a local or development site (or under DISALLOW_FILE_MODS) the server refuses every
    // Composer change from wp-admin, so don't offer any.
    const readOnly = window.loopressData?.composerWritable === false;

    const {
        mutate: installPackage,
        isPending: installing,
        isSuccess: installSuccess,
        isError: installError,
        data: installData,
        error: installErrorData,
        reset: resetInstall,
    } = useMutation<ComposerResult, ApiError, { packageName: string; version: string }>({
        mutationFn: ({ packageName, version }) => {
            /* translators: 1: a Composer package name, 2: its version. */
            setInstalledName(sprintf(__('%1$s v%2$s', 'loopress'), packageName, version));
            return apiFetch<ComposerResult>('/composer/require', {
                method: 'POST',
                body: JSON.stringify({ package: packageName, version }),
            });
        },
        // Read again after a failure too: the answer may be unreadable and the package installed.
        onSettled: () => {
            // Fire and forget: the refetch runs in the background, the mutation does not wait for it.
            void queryClient.invalidateQueries({ queryKey: ['installed-packages'] });
            // A new package can bring a new advisory or platform issue: refresh the banners too.
            void queryClient.invalidateQueries({ queryKey: ['diagnostics'] });
            void queryClient.invalidateQueries({ queryKey: ['audit'] });
        },
    });

    return (
        <>
            <DiagnosticsBanner />
            <AuditBanner />

            {readOnly && (
                <div style={{ marginBottom: 20 }}>
                    <Notice status="info" isDismissible={false}>
                        {window.loopressData?.fileModsAllowed === false
                            ? createInterpolateElement(
                                __('File modifications are disabled on this site (<code>DISALLOW_FILE_MODS</code>), so dependencies are read-only here. Change them in your repository and deploy.', 'loopress'),
                                { code: <code /> },
                            )
                            : createInterpolateElement(
                                __('Dependencies are read-only here: change them in your repository and run <code>lps composer push</code>. wp-admin can only change them on a local or development site.', 'loopress'),
                                { code: <code /> },
                            )}
                    </Notice>
                </div>
            )}

            {!readOnly && (
                <Section
                    title={__('Add a package', 'loopress')}
                    description={createInterpolateElement(
                        __("Changes made here edit this site's composer.json. Run <code>lps composer pull</code> afterwards to bring them back into your repository.", 'loopress'),
                        { code: <code /> },
                    )}
                >
                    <div style={{ maxWidth: 560 }}>
                        <PackageSearch
                            // eslint-disable-next-line @typescript-eslint/require-await -- the prop is typed as returning a Promise
                            onInstall={async (packageName, version) => {
                                resetInstall();
                                // `mutate`, not `mutateAsync`: errors are reported through the
                                // mutation's own isError/error state below, so nothing here
                                // needs to await or catch a rejection.
                                installPackage({ packageName, version });
                            }}
                            disabled={installing}
                        />

                        {installing && (
                            <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 8, color: MUTED }}>
                                <Spinner />
                                {createInterpolateElement(
                                    /* translators: %s: a package name and its version, shown in bold. */
                                    sprintf(__('Installing <strong>%s</strong>…', 'loopress'), installedName),
                                    { strong: <strong /> },
                                )}
                            </div>
                        )}

                        {(installSuccess || installError) && (
                            <div style={{ marginTop: 16 }}>
                                <Notice status={installSuccess ? 'success' : 'error'} isDismissible={false}>
                                    {installSuccess
                                        /* translators: %s: a package name and its version. */
                                        ? sprintf(__('%s installed successfully.', 'loopress'), installedName)
                                        /* translators: 1: a package name and its version, 2: the error message. */
                                        : sprintf(__('Failed to install %1$s: %2$s', 'loopress'), installedName, installErrorData?.message ?? '')
                                    }
                                </Notice>
                                <ComposerOutput output={installData?.output ?? installErrorData?.output} />
                            </div>
                        )}
                    </div>
                </Section>
            )}

            <InstalledPackages readOnly={readOnly} />
        </>
    );
}
