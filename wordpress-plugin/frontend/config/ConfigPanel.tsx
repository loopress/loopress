import { useState } from 'react';
import { ToggleControl } from '@wordpress/components';
import { useQueries, useQuery } from '@tanstack/react-query';
import { apiFetch, ApiError } from '../api';
import { Pill, ResourceSection, Row, Table } from '../ui';
import { asList, ACCENT, CELL, MONO, MUTED } from '../helpers';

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
    other: 'Theme or plugin',
};

interface Form {
    id: number;
    settings?: { form_title?: string };
}

const ACF_TYPES = [
    { route: 'field-groups', label: 'Field group' },
    { route: 'post-types', label: 'Post type' },
    { route: 'taxonomies', label: 'Taxonomy' },
    { route: 'options-pages', label: 'Options page' },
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
function Source({ label }: Readonly<{ label: string }>) {
    return label === 'Loopress' ? <strong style={{ color: ACCENT }}>{label}</strong> : <>{label}</>;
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
            label={hidden > 0 ? `Loopress only (${hidden} hidden)` : 'Loopress only'}
            checked={loopressOnly}
            onChange={setLoopressOnly}
        />
    );

    return { shown, toggle, loopressOnly };
}

function Pull({ command }: Readonly<{ command: string }>) {
    return <>Pulled into your repository with <code>{command}</code>.</>;
}

function AcfSection() {
    const results = useQueries({
        queries: ACF_TYPES.map(({ route }) => ({
            queryKey: ['acf', route],
            queryFn: () => apiFetch<AcfObject[]>(`/acf/${route}`),
            staleTime: 30_000,
        })),
    });
    const rows = results.flatMap((result, i) => asList(result.data).map((object) => ({ ...object, type: ACF_TYPES[i].label })));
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
            errorText={errorText(failed?.error ?? null, 'Failed to load ACF objects.')}
            empty={off ?? 'No field groups, post types, taxonomies or options pages yet.'}
        >
            <Table columns={['Name', 'Type', 'Key']}>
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
            title="Menus"
            description={<Pull command="lps menu pull" />}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={menus.length === 0}
            errorText={errorText(query.error, 'Failed to load menus.')}
            empty="No menus yet."
        >
            <Table columns={['Menu', 'Slug', 'Top-level items']}>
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
            title="Post types"
            description={<>Loopress post types are declared in <code>cpt/</code> files and pulled with <code>lps cpt pull</code>.</>}
            query={query}
            onRetry={() => void query.refetch()}
            actions={toggle || undefined}
            isEmpty={postTypes.length === 0}
            errorText={errorText(query.error, 'Failed to load post types.')}
            empty={loopressOnly && all.length > 0 ? 'None from Loopress. Turn off "Loopress only" to list the rest.' : "No post types."}
        >
            <Table columns={['Name', 'Slug', 'Source', 'Published']}>
                {postTypes.map((postType) => (
                    <Row key={postType.slug}>
                        <td style={CELL}><strong>{postType.label}</strong></td>
                        <td style={MONO}>{postType.slug}</td>
                        <td style={CELL}>
                            <Source label={SOURCE_LABELS[postType.source]} />
                            {postType.conflict && (
                                <Pill tone="warning" title="Declared in cpt/, but this slug was already registered first: the Loopress version is skipped.">
                                    Conflict
                                </Pill>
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
            title="Taxonomies"
            description={<>Loopress taxonomies are declared in <code>taxonomies/</code> files and pulled with <code>lps taxonomy pull</code>. Their terms are never synced.</>}
            query={query}
            onRetry={() => void query.refetch()}
            actions={toggle || undefined}
            isEmpty={taxonomies.length === 0}
            errorText={errorText(query.error, 'Failed to load taxonomies.')}
            empty={loopressOnly && all.length > 0 ? 'None from Loopress. Turn off "Loopress only" to list the rest.' : "No taxonomies."}
        >
            <Table columns={['Name', 'Slug', 'Source', 'Attached to', 'Terms']}>
                {taxonomies.map((taxonomy) => (
                    <Row key={taxonomy.slug}>
                        <td style={CELL}><strong>{taxonomy.label}</strong></td>
                        <td style={MONO}>{taxonomy.slug}</td>
                        <td style={CELL}>
                            <Source label={SOURCE_LABELS[taxonomy.source]} />
                            {taxonomy.conflict && (
                                <Pill tone="warning" title="Declared in taxonomies/, but this slug was already registered first: the Loopress version is skipped.">
                                    Conflict
                                </Pill>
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
            title="Meta"
            description={<>Loopress meta keys are declared in <code>meta/</code> files and pulled with <code>lps meta pull</code>. Their values are never synced.</>}
            query={query}
            onRetry={() => void query.refetch()}
            actions={toggle || undefined}
            isEmpty={keys.length === 0}
            errorText={errorText(query.error, 'Failed to load meta keys.')}
            empty={loopressOnly && all.length > 0 ? 'None from Loopress. Turn off "Loopress only" to list the rest.' : "No registered meta keys."}
        >
            <Table columns={['Key', 'Post type', 'Type', 'Source', 'REST']}>
                {keys.map((meta) => (
                    <Row key={`${meta.postType}/${meta.key}`}>
                        <td style={MONO}>{meta.key}</td>
                        <td style={MONO}>{meta.postType}</td>
                        <td style={CELL}>{meta.type}</td>
                        <td style={CELL}>
                            <Source label={meta.source === 'loopress' ? 'Loopress' : 'Theme or plugin'} />
                            {meta.conflict && (
                                <Pill tone="warning" title="Declared in meta/, but this key was already registered first: the Loopress version is skipped.">
                                    Conflict
                                </Pill>
                            )}
                            {meta.acf && <Pill title="An ACF field uses the same name. Information only, it changes nothing.">ACF field</Pill>}
                        </td>
                        <td style={CELL}>{meta.showInRest ? 'Yes' : 'No'}</td>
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
            title="Roles"
            description={<>Loopress roles are declared in <code>roles/</code> files and pulled with <code>lps role pull</code>. Which users have them is never synced.</>}
            query={query}
            onRetry={() => void query.refetch()}
            actions={toggle || undefined}
            isEmpty={roles.length === 0}
            errorText={errorText(query.error, 'Failed to load roles.')}
            empty={loopressOnly && all.length > 0 ? 'None from Loopress. Turn off "Loopress only" to list the rest.' : "No roles."}
        >
            <Table columns={['Name', 'Slug', 'Source', 'Users']}>
                {roles.map((role) => (
                    <Row key={role.slug}>
                        <td style={CELL}><strong>{role.label}</strong></td>
                        <td style={MONO}>{role.slug}</td>
                        <td style={CELL}>
                            <Source label={SOURCE_LABELS[role.source]} />
                            {role.conflict && (
                                <Pill tone="warning" title="Declared in roles/, but a role with this slug is already saved on the site: the Loopress version is skipped.">
                                    Conflict
                                </Pill>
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
            title="Forms"
            description={<Pull command="lps form pull" />}
            query={{ ...query, isError: query.isError && !off }}
            onRetry={() => void query.refetch()}
            isEmpty={forms.length === 0}
            errorText={errorText(query.error, 'Failed to load forms.')}
            empty={off ?? 'No forms yet.'}
        >
            <Table columns={['Form', 'ID']}>
                {forms.map((form) => (
                    <Row key={form.id}>
                        <td style={CELL}><strong>{form.settings?.form_title || `Form ${form.id}`}</strong></td>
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
                Configuration stored in WordPress and synced with the Loopress CLI, listed read-only.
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
