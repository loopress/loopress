import { useQuery } from '@tanstack/react-query';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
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

const PAGE_STATUS: Record<string, string> = {
    publish: __('Published', 'loopress'),
    future: __('Scheduled', 'loopress'),
    pending: __('Pending', 'loopress'),
    private: __('Private', 'loopress'),
    draft: __('Draft', 'loopress'),
};

function errorText(error: Error | null, fallback: string): string {
    return error?.message || fallback;
}

export function PagesSection() {
    const query = useList<PushedPage[]>('pages', '/pages');
    const pages = asArray(query.data);

    return (
        <ResourceSection
            title={__('Pages', 'loopress')}
            description={createInterpolateElement(__('Pushed from <code>pages/</code> with <code>lps page push</code>.', 'loopress'), { code: <code /> })}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={pages.length === 0}
            errorText={errorText(query.error, __('Failed to load pages.', 'loopress'))}
            empty={createInterpolateElement(__('No pages pushed yet. Push some with <code>lps page push</code>.', 'loopress'), { code: <code /> })}
        >
            <Table columns={[__('Page', 'loopress'), __('Slug', 'loopress'), __('Status', 'loopress')]}>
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
            title={__('Patterns', 'loopress')}
            description={createInterpolateElement(__('Pulled into your repository with <code>lps pattern pull</code>.', 'loopress'), { code: <code /> })}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={patterns.length === 0}
            errorText={errorText(query.error, __('Failed to load patterns.', 'loopress'))}
            empty={createInterpolateElement(__('No patterns pushed yet. Push some with <code>lps pattern push</code>.', 'loopress'), { code: <code /> })}
        >
            <Table columns={[__('Pattern', 'loopress'), __('Slug', 'loopress')]}>
                {patterns.map((pattern) => (
                    <Row key={pattern.slug}>
                        <td style={CELL}>
                            <strong>{pattern.label}</strong>
                            {pattern.conflict && (
                                <Pill tone="warning" title={__('Declared in patterns/, but this slug was already registered first: the Loopress version is skipped.', 'loopress')}>
                                    {__('Conflict', 'loopress')}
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

function templatesDescription(child: ChildTheme | undefined): React.ReactNode {
    const elements = { code: <code /> };
    if (!child?.exists) {
        return createInterpolateElement(__('Pushed from <code>theme/</code> with <code>lps theme child push</code>.', 'loopress'), elements);
    }
    const text = child.active
        /* translators: %s: the child theme's folder name, shown as code. */
        ? __('In the Loopress child theme <code>%s</code> (active), pushed with <code>lps theme child push</code>.', 'loopress')
        /* translators: %s: the child theme's folder name, shown as code. */
        : __('In the Loopress child theme <code>%s</code> (not active), pushed with <code>lps theme child push</code>.', 'loopress');
    return createInterpolateElement(sprintf(text, child.stylesheet), elements);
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
            title={__('Block templates', 'loopress')}
            description={templatesDescription(child)}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={rows.length === 0}
            errorText={errorText(query.error, __('Failed to load block templates.', 'loopress'))}
            empty={createInterpolateElement(__('No block templates pushed yet. Push some with <code>lps theme child push</code>.', 'loopress'), { code: <code /> })}
        >
            <Table columns={[__('Template', 'loopress'), __('Type', 'loopress')]}>
                {rows.map((row) => (
                    <Row key={`${row.kind}:${row.slug}`}>
                        <td style={MONO}>
                            {row.slug}
                            {customized.has(`${row.kind === 'Template' ? 'templates' : 'parts'}/${row.slug}`) && (
                                <Pill tone="warning" title={__('Edited in the Site Editor: its database copy wins over the pushed file.', 'loopress')}>
                                    {__('Edited in the Site Editor', 'loopress')}
                                </Pill>
                            )}
                        </td>
                        <td style={CELL}>{row.kind === 'Template' ? __('Template', 'loopress') : __('Part', 'loopress')}</td>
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
            title={__('Dynamic blocks', 'loopress')}
            description={createInterpolateElement(__('Pulled into your repository with <code>lps block pull</code>.', 'loopress'), { code: <code /> })}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={blocks.length === 0}
            errorText={errorText(query.error, __('Failed to load dynamic blocks.', 'loopress'))}
            empty={createInterpolateElement(__('No dynamic blocks pushed yet. Push some with <code>lps block push</code>.', 'loopress'), { code: <code /> })}
        >
            <Table columns={[__('Block', 'loopress'), __('Files', 'loopress')]}>
                {blocks.map((block) => (
                    <Row key={block.slug}>
                        <td style={MONO}>
                            loopress/{block.slug}
                            {block.error && <Pill tone="error" title={block.error}>{__('Not registered', 'loopress')}</Pill>}
                            {block.runtimeError && <Pill tone="error" title={/* translators: 1: a date, 2: an error message. */ sprintf(__('%1$s: %2$s', 'loopress'), block.runtimeError.at, block.runtimeError.message)}>{__('Render failed', 'loopress')}</Pill>}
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
            title={__('Snippets', 'loopress')}
            description={createInterpolateElement(__('Pulled into your repository with <code>lps snippet pull</code>.', 'loopress'), { code: <code /> })}
            query={{ ...query, isError: query.isError && !off }}
            onRetry={() => void query.refetch()}
            isEmpty={snippets.length === 0}
            errorText={errorText(query.error, __('Failed to load snippets.', 'loopress'))}
            empty={off ? `${off}.` : createInterpolateElement(__('No snippets yet. Push some with <code>lps snippet push</code>.', 'loopress'), { code: <code /> })}
        >
            <Table columns={[__('Snippet', 'loopress'), __('Type', 'loopress'), __('Status', 'loopress')]}>
                {snippets.map((snippet) => (
                    <Row key={snippet.id}>
                        <td style={CELL}><strong>{snippet.name || `#${snippet.id}`}</strong></td>
                        <td style={CELL}>{snippet.type ?? 'php'}</td>
                        <td style={CELL}>{snippet.active ? __('Active', 'loopress') : <span style={{ color: MUTED }}>{__('Inactive', 'loopress')}</span>}</td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}
