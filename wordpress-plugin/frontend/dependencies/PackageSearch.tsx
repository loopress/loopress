import { useState, type FormEvent } from 'react';
import { useDebounce } from 'use-debounce';
import { useQuery } from '@tanstack/react-query';
import { Button, ComboboxControl, SelectControl, Spinner } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { MUTED } from '../helpers';
import type { PackagistPackage, PackageVersion } from '../types';

interface Props {
    onInstall: (packageName: string, version: string) => Promise<void>;
    disabled: boolean;
}

// Spelled out instead of a colored icon: the select can't style its options, and color alone
// says nothing to a screen reader.
function phpNote(v: PackageVersion): string {
    /* translators: %s: a PHP version constraint, e.g. ">=8.1". */
    if (v.php_compatible === false) return sprintf(__(', requires PHP %s', 'loopress'), v.php_constraint ?? '');
    if (v.php_compatible === null) return __(', PHP compatibility unknown', 'loopress');
    return '';
}

export function PackageSearch({ onInstall, disabled }: Readonly<Props>) {
    const [query, setQuery]           = useState('');
    const [debouncedQuery]            = useDebounce(query, 500);
    const [selected, setSelected]     = useState<PackagistPackage | null>(null);

    const [picked, setPicked]         = useState('');
    const [submitting, setSubmitting] = useState(false);

    const { data: results = [], isFetching: searching, isError: searchFailed } = useQuery<PackagistPackage[]>({
        queryKey: ['packagist-search', debouncedQuery],
        queryFn: async () => {
            const r = await fetch(`https://packagist.org/search.json?q=${encodeURIComponent(debouncedQuery)}&per_page=8`);
            if (!r.ok) throw new Error(`Packagist returned ${r.status}`);
            const d: { results?: PackagistPackage[] } = await r.json();
            return d.results ?? [];
        },
        enabled: query.length >= 2 && debouncedQuery.length >= 2 && !selected,
        staleTime: 30_000,
    });

    const { data: versions = [], isFetching: versionsLoading, isError: versionsFailed } = useQuery<PackageVersion[]>({
        queryKey: ['versions', selected?.name],
        queryFn: () => apiFetch<PackageVersion[]>(`/composer/versions?package=${encodeURIComponent(selected!.name)}`),
        enabled: !!selected,
        staleTime: 60_000,
    });

    // The user's pick wins; until then the first PHP-compatible version is the default.
    const defaultVersion = (versions.find(v => v.php_compatible === true)
        ?? versions.find(v => v.php_compatible === null)
        ?? versions[0])?.version ?? '';
    const version = picked || defaultVersion;

    const handleSelect = (pkg: PackagistPackage) => {
        setSelected(pkg);
        setPicked('');
    };

    const handleClear = () => {
        setSelected(null);
        setQuery('');
        setPicked('');
    };

    const onSubmit = async (e: FormEvent) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            await onInstall(selected!.name, version);
        } finally {
            setSubmitting(false);
        }
    };

    // ── Step 1 : search results ───────────────────────────────────────────────

    if (!selected) return (
        <div>
            <ComboboxControl
                label={__('Search a Composer package', 'loopress')}
                value={null}
                options={results.map(pkg => ({ value: pkg.name, label: pkg.name }))}
                onChange={(value) => {
                    const pkg = results.find(p => p.name === value);
                    if (pkg) handleSelect(pkg);
                }}
                isLoading={searching}
                onFilterValueChange={setQuery}
                placeholder={__('e.g. guzzlehttp/guzzle', 'loopress')}
                __next40pxDefaultSize
            />
            {searchFailed && (
                <p style={{ margin: '6px 0 0', fontSize: 12, color: '#cc1818' }}>
                    {__('Unable to reach Packagist. Check your internet connection.', 'loopress')}
                </p>
            )}
        </div>
    );

    // ── Step 2 : version picker ───────────────────────────────────────────────

    /* translators: %s: a package version. */
    const installLabel = version ? sprintf(__('Install %s', 'loopress'), version) : __('Install', 'loopress');

    return (
        <form style={{ display: 'flex', flexDirection: 'column', gap: 12 }} onSubmit={(e) => {
            // The handler returns nothing: the install error shows in the parent's notice, `onInstall` never rejects there.
            void onSubmit(e);
        }}>
            <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '8px 14px', background: '#f6f7f7',
                border: '1px solid #ddd', borderRadius: 4,
            }}>
                <div>
                    <strong style={{ fontSize: 13 }}>{selected.name}</strong>
                    {selected.description && (
                        <p style={{ margin: '2px 0 0', fontSize: 12, color: MUTED }}>{selected.description}</p>
                    )}
                </div>
                <Button variant="tertiary" size="small" onClick={handleClear}>{__('Change', 'loopress')}</Button>
            </div>

            {versionsLoading && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: MUTED, fontSize: 13 }}>
                    <Spinner /> {__('Fetching versions…', 'loopress')}
                </div>
            )}

            {!versionsLoading && versions.length > 0 && (
                <div>
                    <SelectControl
                        label={__('Version', 'loopress')}
                        value={version}
                        options={versions.map((v, idx) => ({
                            value: v.version,
                            label: `${v.version}${idx === 0 ? __(' (latest)', 'loopress') : ''}${phpNote(v)}`,
                        }))}
                        onChange={(val) => setPicked(val)}
                        __next40pxDefaultSize
                        __nextHasNoMarginBottom
                    />
                    {version && (() => {
                        const sel = versions.find(v => v.version === version);
                        // `null` is a package that states no PHP requirement: nothing to warn about.
                        if (sel?.php_compatible !== false) return null;
                        return (
                            <p style={{ margin: '6px 0 0', fontSize: 12, color: '#cc1818' }}>
                                {/* translators: 1: a PHP version constraint, 2: the PHP version of this server. */ sprintf(__('This version requires PHP %1$s (your server: PHP %2$s)', 'loopress'), sel.php_constraint ?? '', window.loopressData?.phpVersion ?? '?')}
                            </p>
                        );
                    })()}
                </div>
            )}

            {!versionsLoading && versionsFailed && (
                <p style={{ margin: 0, fontSize: 13, color: '#cc1818' }}>
                    {__('Unable to fetch versions for this package.', 'loopress')}
                </p>
            )}

            {!versionsLoading && !versionsFailed && versions.length === 0 && (
                <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>{__('No stable versions found.', 'loopress')}</p>
            )}

            <Button
                variant="primary"
                type="submit"
                disabled={disabled || versionsLoading || !version || submitting}
            >
                {submitting ? __('Installing…', 'loopress') : installLabel}
            </Button>
        </form>
    );
}
