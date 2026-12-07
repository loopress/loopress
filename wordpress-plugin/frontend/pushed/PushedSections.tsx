import { useQuery } from '@tanstack/react-query';
import { apiFetch, ApiError } from '../api';
import { Pill, ResourceSection, Row, Table } from '../ui';
import { CELL, MONO, MUTED } from '../helpers';
import type { ChildTheme, PushedBlock, PushedPage, PushedSnippet, RegisteredPattern } from '../types';

// Read-only lists of what the CLI pushes besides REST routes, hooks and apps: the same endpoints
// its `list` commands call, so the tab shows what `lps <resource> list` would print.

function useList<T>(key: string, path: string) {
    return useQuery<T>({ queryKey: [key], queryFn: () => apiFetch<T>(path), staleTime: 30_000 });
}

function asArray<T>(data: T[] | undefined): T[] {
    return Array.isArray(data) ? data : [];
}

const PAGE_STATUS: Record<string, string> = { publish: 'Published', future: 'Scheduled', pending: 'Pending', private: 'Private', draft: 'Draft' };

function errorText(error: Error | null, fallback: string): string {
    return error?.message || fallback;
}

export function PagesSection() {
    const query = useList<PushedPage[]>('pages', '/pages');
    const pages = asArray(query.data);

    return (
        <ResourceSection
            title="Pages"
            description={<>Pushed from <code>pages/</code> with <code>lps page push</code>.</>}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={pages.length === 0}
            errorText={errorText(query.error, 'Failed to load pages.')}
            empty={<>No pages pushed yet. Push some with <code>lps page push</code>.</>}
        >
            <Table columns={['Page', 'Slug', 'Status']}>
                {pages.map((page) => (
                    <Row key={page.slug}>
                        <td style={CELL}>
                            <strong>{page.link ? <a href={page.link}>{page.title || page.slug}</a> : page.title || page.slug}</strong>
                        </td>
                        <td style={MONO}>{page.slug}</td>
                        <td style={CELL}>{PAGE_STATUS[page.status] ?? page.status}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

// Only Loopress's: the theme's and plugins' patterns are not pulled or pushed.
export function PatternsSection() {
    const query = useList<RegisteredPattern[]>('registered-patterns', '/registered-patterns');
    const patterns = asArray(query.data).filter((pattern) => pattern.managed || pattern.conflict);

    return (
        <ResourceSection
            title="Patterns"
            description={<>Pulled into your repository with <code>lps pattern pull</code>.</>}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={patterns.length === 0}
            errorText={errorText(query.error, 'Failed to load patterns.')}
            empty={<>No patterns pushed yet. Push some with <code>lps pattern push</code>.</>}
        >
            <Table columns={['Pattern', 'Slug']}>
                {patterns.map((pattern) => (
                    <Row key={pattern.slug}>
                        <td style={CELL}>
                            <strong>{pattern.label}</strong>
                            {pattern.conflict && (
                                <Pill tone="warning" title="Declared in patterns/, but this slug was already registered first: the Loopress version is skipped.">
                                    Conflict
                                </Pill>
                            )}
                        </td>
                        <td style={MONO}>{pattern.slug}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

export function BlockTemplatesSection() {
    const query = useList<ChildTheme>('child-theme', '/child-theme');
    const child = query.data;
    const customized = new Set(asArray(child?.customized));
    const rows = child?.exists
        ? [
              ...asArray(child.templates).map((template) => ({ slug: template.slug, kind: 'Template' })),
              ...asArray(child.parts).map((part) => ({ slug: part.slug, kind: 'Part' })),
          ]
        : [];

    return (
        <ResourceSection
            title="Block templates"
            description={
                child?.exists
                    ? <>In the Loopress child theme <code>{child.stylesheet}</code> ({child.active ? 'active' : 'not active'}), pushed with <code>lps theme child push</code>.</>
                    : <>Pushed from <code>theme/</code> with <code>lps theme child push</code>.</>
            }
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={rows.length === 0}
            errorText={errorText(query.error, 'Failed to load block templates.')}
            empty={<>No block templates pushed yet. Push some with <code>lps theme child push</code>.</>}
        >
            <Table columns={['Template', 'Type']}>
                {rows.map((row) => (
                    <Row key={`${row.kind}:${row.slug}`}>
                        <td style={MONO}>
                            {row.slug}
                            {customized.has(`${row.kind === 'Template' ? 'templates' : 'parts'}/${row.slug}`) && (
                                <Pill tone="warning" title="Edited in the Site Editor: its database copy wins over the pushed file.">
                                    Edited in the Site Editor
                                </Pill>
                            )}
                        </td>
                        <td style={CELL}>{row.kind}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

export function BlocksSection() {
    const query = useList<PushedBlock[]>('block-files', '/block-files');
    const blocks = asArray(query.data);

    return (
        <ResourceSection
            title="Dynamic blocks"
            description={<>Pulled into your repository with <code>lps block pull</code>.</>}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={blocks.length === 0}
            errorText={errorText(query.error, 'Failed to load dynamic blocks.')}
            empty={<>No dynamic blocks pushed yet. Push some with <code>lps block push</code>.</>}
        >
            <Table columns={['Block', 'Files']}>
                {blocks.map((block) => (
                    <Row key={block.slug}>
                        <td style={MONO}>
                            loopress/{block.slug}
                            {block.error && <Pill tone="error" title={block.error}>Not registered</Pill>}
                            {block.runtimeError && <Pill tone="error" title={`${block.runtimeError.at}: ${block.runtimeError.message}`}>Render failed</Pill>}
                        </td>
                        <td style={CELL}>{Object.keys(block.files ?? {}).join(', ')}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}

export function SnippetsSection() {
    const query = useList<PushedSnippet[]>('snippets', '/snippets');
    // 409 when neither WPCode nor Code Snippets is active: an optional integration, not a failure.
    const off = query.error instanceof ApiError && query.error.status === 409 ? query.error.message : null;
    // Rows cached from before the integration turned off are not the current state.
    const snippets = off ? [] : asArray(query.data);

    return (
        <ResourceSection
            title="Snippets"
            description={<>Pulled into your repository with <code>lps snippet pull</code>.</>}
            query={{ ...query, isError: query.isError && !off }}
            onRetry={() => void query.refetch()}
            isEmpty={snippets.length === 0}
            errorText={errorText(query.error, 'Failed to load snippets.')}
            empty={off ? `${off}.` : <>No snippets yet. Push some with <code>lps snippet push</code>.</>}
        >
            <Table columns={['Snippet', 'Type', 'Status']}>
                {snippets.map((snippet) => (
                    <Row key={snippet.id}>
                        <td style={CELL}><strong>{snippet.name || `#${snippet.id}`}</strong></td>
                        <td style={CELL}>{snippet.type ?? 'php'}</td>
                        <td style={CELL}>{snippet.active ? 'Active' : <span style={{ color: MUTED }}>Inactive</span>}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}
