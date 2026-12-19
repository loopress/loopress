import { useState } from 'react';
import { ToggleControl } from '@wordpress/components';
import { useQueries, useQuery } from '@tanstack/react-query';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch, ApiError } from '../api';
import { Pill, ResourceSection, Row, Table } from '../ui';
import { asList, CELL, MONO, MUTED } from '../helpers';

// Mirrors the plugin's list endpoints (AcfService::list(), MenuService::exportMenu(),
// PostTypeService::registered(), TaxonomyService::registered(), PostMetaService::registered(),
// RoleService::registered(),
// WPFormsProvider::toCanonical()), only the fields shown.
interface AcfObject {
    key: string;
    title?: string;
}

interface Menu {
    slug: string;
    name: string;
    items: unknown[];
}

interface RegisteredPostType {
    slug: string;
    label: string;
    source: 'loopress' | 'wordpress' | 'acf' | 'cptui' | 'other';
    count: number;
    managed: boolean;
    conflict: boolean;
}

// `count` is the number of terms here, published posts for a post type.
interface RegisteredTaxonomy extends RegisteredPostType {
    objectTypes: string[];
}

interface RegisteredMeta {
    postType: string;
    key: string;
    type: string;
    showInRest: boolean;
    source: 'loopress' | 'wordpress' | 'other';
    acf: boolean;
    conflict: boolean;
}

const SOURCE_LABELS: Record<RegisteredPostType['source'], string> = {
    loopress: 'Loopress',
    wordpress: 'WordPress',
    acf: 'ACF',
    cptui: 'CPT UI',
    other: __('Theme or plugin', 'loopress'),
};

interface Form {
    id: number;
    settings?: { form_title?: string };
}

const ACF_TYPES = [
    { route: 'field-groups', label: __('Field group', 'loopress') },
    { route: 'post-types', label: __('Post type', 'loopress') },
    { route: 'taxonomies', label: __('Taxonomy', 'loopress') },
    { route: 'options-pages', label: __('Options page', 'loopress') },
];

// The error the endpoint itself gives ("ACF is not active", "WPForms is not active"...) says
// more than a generic failure.
function errorText(error: Error | null, fallback: string): string {
    return error?.message || fallback;
}

// ACF (400) and the forms endpoint (409) refuse with that reason when their plugin isn't
// installed: an optional integration, not a failure, so it reads as a note, not a red error.
function notActive(error: Error | null | undefined): string | null {
    return error instanceof ApiError && (error.status === 400 || error.status === 409) ? error.message : null;
}

// Loopress-owned rows stand out among the WordPress and third-party ones listed beside them.
function Source({ source }: Readonly<{ source: RegisteredPostType['source'] }>) {
    return source === 'loopress' ? <strong>{SOURCE_LABELS[source]}</strong> : <>{SOURCE_LABELS[source]}</>;
}

// Shown in place of a site-wide table when every row is hidden by the "Loopress only" filter.
const NONE_FROM_LOOPRESS = __('None from Loopress. Turn off "Loopress only" to list the rest.', 'loopress');

// A Conflict pill, its title saying where the skipped declaration lives.
function Conflict({ title }: Readonly<{ title: string }>) {
    return <Pill tone="warning" title={title}>{__('Conflict', 'loopress')}</Pill>;
}

// The site-wide lists show Loopress rows (and conflicts, which need attention) by default.
function keepsLoopress(row: Readonly<{ source: string; conflict: boolean }>): boolean {
    return row.source === 'loopress' || row.conflict;
}

// Filter shared by the four site-wide tables: a toggle for the section header, the rows to show,
// and how many are hidden.
function useLoopressFilter<T extends { source: string; conflict: boolean }>(rows: T[]) {
    const [loopressOnly, setLoopressOnly] = useState(true);
    const shown = loopressOnly ? rows.filter(keepsLoopress) : rows;
    const hidden = rows.length - shown.length;
    const toggle = rows.length > 0 && (
        <ToggleControl
            __nextHasNoMarginBottom
            /* translators: %d: how many rows the filter hides. */
            label={hidden > 0 ? sprintf(__('Loopress only (%d hidden)', 'loopress'), hidden) : __('Loopress only', 'loopress')}
            checked={loopressOnly}
            onChange={setLoopressOnly}
        />
    );

    return { shown, toggle, loopressOnly };
}

function Pull({ command }: Readonly<{ command: string }>) {
    return createInterpolateElement(__('Pulled into your repository with <command/>.', 'loopress'), { command: <code>{command}</code> });
}

function AcfSection() {
    const results = useQueries({
        queries: ACF_TYPES.map(({ route }) => ({
            queryKey: ['acf', route],
            queryFn: () => apiFetch<AcfObject[]>(`/acf/${route}`),
            staleTime: 30_000,
        })),
    });
    const rows = results.flatMap((result, i) => asList(result.data).map((object) => ({ ...object, type: ACF_TYPES[i]?.label })));
    const failed = results.find((result) => result.isError);
    const off = notActive(failed?.error);

    return (
        <ResourceSection
            title="ACF"
            description={<Pull command="lps acf pull" />}
            query={{
                isPending: results.some((result) => result.isPending),
                isFetching: results.some((result) => result.isFetching),
                isError: Boolean(failed) && !off,
            }}
            onRetry={() => {
                for (const result of results) if (result.isError) void result.refetch();
            }}
            isEmpty={rows.length === 0}
            errorText={errorText(failed?.error ?? null, __('Failed to load ACF objects.', 'loopress'))}
            empty={off ?? __('No field groups, post types, taxonomies or options pages yet.', 'loopress')}
        >
            <Table columns={[__('Name', 'loopress'), __('Type', 'loopress'), __('Key', 'loopress')]}>
                {rows.map((object) => (
                    <Row key={object.key}>
                        <td style={CELL}><strong>{object.title || object.key}</strong></td>
                        <td style={CELL}>{object.type}</td>
                        <td style={MONO}>{object.key}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

function MenusSection() {
    const query = useQuery<Menu[]>({ queryKey: ['menus'], queryFn: () => apiFetch<Menu[]>('/menus'), staleTime: 30_000 });
    const menus = asList(query.data);

    return (
        <ResourceSection
            title={__('Menus', 'loopress')}
            description={<Pull command="lps menu pull" />}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={menus.length === 0}
            errorText={errorText(query.error, __('Failed to load menus.', 'loopress'))}
            empty={__('No menus yet.', 'loopress')}
        >
            <Table columns={[__('Menu', 'loopress'), __('Slug', 'loopress'), __('Top-level items', 'loopress')]}>
                {menus.map((menu) => (
                    <Row key={menu.slug}>
                        <td style={CELL}><strong>{menu.name}</strong></td>
                        <td style={MONO}>{menu.slug}</td>
                        <td style={CELL}>{menu.items.length}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

// Every post type on the site, not only Loopress's, so a site can be reviewed before moving its
// post types into cpt/ files.
function PostTypesSection() {
    const query = useQuery<RegisteredPostType[]>({
        queryKey: ['registered-post-types'],
        queryFn: () => apiFetch<RegisteredPostType[]>('/registered-post-types'),
        staleTime: 30_000,
    });
    const all = asList(query.data);
    const { shown: postTypes, toggle, loopressOnly } = useLoopressFilter(all);

    return (
        <ResourceSection
            title={__('Post types', 'loopress')}
            description={createInterpolateElement(__('Loopress post types are declared in <code>cpt/</code> files and pulled with <code>lps cpt pull</code>.', 'loopress'), { code: <code /> })}
            query={query}
            onRetry={() => void query.refetch()}
            actions={toggle || undefined}
            isEmpty={postTypes.length === 0}
            errorText={errorText(query.error, __('Failed to load post types.', 'loopress'))}
            empty={loopressOnly && all.length > 0 ? NONE_FROM_LOOPRESS : __('No post types.', 'loopress')}
        >
            <Table columns={[__('Name', 'loopress'), __('Slug', 'loopress'), __('Source', 'loopress'), __('Published', 'loopress')]}>
                {postTypes.map((postType) => (
                    <Row key={postType.slug}>
                        <td style={CELL}><strong>{postType.label}</strong></td>
                        <td style={MONO}>{postType.slug}</td>
                        <td style={CELL}>
                            <Source source={postType.source} />
                            {postType.conflict && (
                                <Conflict title={__('Declared in cpt/, but this slug was already registered first: the Loopress version is skipped.', 'loopress')} />
                            )}
                        </td>
                        <td style={CELL}>{postType.count}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

// Same as PostTypesSection: every taxonomy on the site, only its structure, never its terms.
function TaxonomiesSection() {
    const query = useQuery<RegisteredTaxonomy[]>({
        queryKey: ['registered-taxonomies'],
        queryFn: () => apiFetch<RegisteredTaxonomy[]>('/registered-taxonomies'),
        staleTime: 30_000,
    });
    const all = asList(query.data);
    const { shown: taxonomies, toggle, loopressOnly } = useLoopressFilter(all);

    return (
        <ResourceSection
            title={__('Taxonomies', 'loopress')}
            description={createInterpolateElement(__('Loopress taxonomies are declared in <code>taxonomies/</code> files and pulled with <code>lps taxonomy pull</code>. Their terms are never synced.', 'loopress'), { code: <code /> })}
            query={query}
            onRetry={() => void query.refetch()}
            actions={toggle || undefined}
            isEmpty={taxonomies.length === 0}
            errorText={errorText(query.error, __('Failed to load taxonomies.', 'loopress'))}
            empty={loopressOnly && all.length > 0 ? NONE_FROM_LOOPRESS : __('No taxonomies.', 'loopress')}
        >
            <Table columns={[__('Name', 'loopress'), __('Slug', 'loopress'), __('Source', 'loopress'), __('Attached to', 'loopress'), __('Terms', 'loopress')]}>
                {taxonomies.map((taxonomy) => (
                    <Row key={taxonomy.slug}>
                        <td style={CELL}><strong>{taxonomy.label}</strong></td>
                        <td style={MONO}>{taxonomy.slug}</td>
                        <td style={CELL}>
                            <Source source={taxonomy.source} />
                            {taxonomy.conflict && (
                                <Conflict title={__('Declared in taxonomies/, but this slug was already registered first: the Loopress version is skipped.', 'loopress')} />
                            )}
                        </td>
                        <td style={MONO}>{taxonomy.objectTypes.join(', ')}</td>
                        <td style={CELL}>{taxonomy.count}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

// Meta keys registered per post type, only the keys, never their values. Most plugins don't
// register theirs, so this lists what register_post_meta() knows about, not every key in use.
function MetaSection() {
    const query = useQuery<RegisteredMeta[]>({
        queryKey: ['registered-post-meta'],
        queryFn: () => apiFetch<RegisteredMeta[]>('/registered-post-meta'),
        staleTime: 30_000,
    });
    const all = asList(query.data);
    const { shown: keys, toggle, loopressOnly } = useLoopressFilter(all);

    return (
        <ResourceSection
            title={__('Meta', 'loopress')}
            description={createInterpolateElement(__('Loopress meta keys are declared in <code>meta/</code> files and pulled with <code>lps meta pull</code>. Their values are never synced.', 'loopress'), { code: <code /> })}
            query={query}
            onRetry={() => void query.refetch()}
            actions={toggle || undefined}
            isEmpty={keys.length === 0}
            errorText={errorText(query.error, __('Failed to load meta keys.', 'loopress'))}
            empty={loopressOnly && all.length > 0 ? NONE_FROM_LOOPRESS : __('No registered meta keys.', 'loopress')}
        >
            <Table columns={[__('Key', 'loopress'), __('Post type', 'loopress'), __('Type', 'loopress'), __('Source', 'loopress'), 'REST']}>
                {keys.map((meta) => (
                    <Row key={`${meta.postType}/${meta.key}`}>
                        <td style={MONO}>{meta.key}</td>
                        <td style={MONO}>{meta.postType}</td>
                        <td style={CELL}>{meta.type}</td>
                        <td style={CELL}>
                            <Source source={meta.source === 'loopress' ? 'loopress' : 'other'} />
                            {meta.conflict && (
                                <Conflict title={__('Declared in meta/, but this key was already registered first: the Loopress version is skipped.', 'loopress')} />
                            )}
                            {meta.acf && <Pill title={__('An ACF field uses the same name. Information only, it changes nothing.', 'loopress')}>{__('ACF field', 'loopress')}</Pill>}
                        </td>
                        <td style={CELL}>{meta.showInRest ? __('Yes', 'loopress') : __('No', 'loopress')}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

// Every role on the site. Loopress roles live in memory only, never in the roles option.
function RolesSection() {
    const query = useQuery<RegisteredPostType[]>({
        queryKey: ['registered-roles'],
        queryFn: () => apiFetch<RegisteredPostType[]>('/registered-roles'),
        staleTime: 30_000,
    });
    const all = asList(query.data);
    const { shown: roles, toggle, loopressOnly } = useLoopressFilter(all);

    return (
        <ResourceSection
            title={__('Roles', 'loopress')}
            description={createInterpolateElement(__('Loopress roles are declared in <code>roles/</code> files and pulled with <code>lps role pull</code>. Which users have them is never synced.', 'loopress'), { code: <code /> })}
            query={query}
            onRetry={() => void query.refetch()}
            actions={toggle || undefined}
            isEmpty={roles.length === 0}
            errorText={errorText(query.error, __('Failed to load roles.', 'loopress'))}
            empty={loopressOnly && all.length > 0 ? NONE_FROM_LOOPRESS : __('No roles.', 'loopress')}
        >
            <Table columns={[__('Name', 'loopress'), __('Slug', 'loopress'), __('Source', 'loopress'), __('Users', 'loopress')]}>
                {roles.map((role) => (
                    <Row key={role.slug}>
                        <td style={CELL}><strong>{role.label}</strong></td>
                        <td style={MONO}>{role.slug}</td>
                        <td style={CELL}>
                            <Source source={role.source} />
                            {role.conflict && (
                                <Conflict title={__('Declared in roles/, but a role with this slug is already saved on the site: the Loopress version is skipped.', 'loopress')} />
                            )}
                        </td>
                        <td style={CELL}>{role.count}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

function FormsSection() {
    const query = useQuery<Form[]>({ queryKey: ['forms'], queryFn: () => apiFetch<Form[]>('/forms'), staleTime: 30_000 });
    const forms = asList(query.data);
    const off = notActive(query.error);

    return (
        <ResourceSection
            title={__('Forms', 'loopress')}
            description={<Pull command="lps form pull" />}
            query={{ ...query, isError: query.isError && !off }}
            onRetry={() => void query.refetch()}
            isEmpty={forms.length === 0}
            errorText={errorText(query.error, __('Failed to load forms.', 'loopress'))}
            empty={off ?? __('No forms yet.', 'loopress')}
        >
            <Table columns={[__('Form', 'loopress'), 'ID']}>
                {forms.map((form) => (
                    <Row key={form.id}>
                        <td style={CELL}><strong>{form.settings?.form_title || sprintf(/* translators: %d: the WPForms form ID. */ __('Form %d', 'loopress'), form.id)}</strong></td>
                        <td style={MONO}>{form.id}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

// The configuration Loopress syncs (Loopress Light's whole scope), next to the Code tab's
// deployed code (Full only): the same split as the two editions. Read-only, like Code.
export function ConfigPanel() {
    return (
        <>
            <p style={{ color: MUTED, fontSize: 13, marginTop: 0 }}>
                {__('Configuration stored in WordPress, pushed and pulled with the Loopress CLI, listed read-only.', 'loopress')}
            </p>
            <AcfSection />
            <MenusSection />
            <PostTypesSection />
            <TaxonomiesSection />
            <MetaSection />
            <RolesSection />
            <FormsSection />
        </>
    );
}
