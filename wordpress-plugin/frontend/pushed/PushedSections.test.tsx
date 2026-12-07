import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '../api';
import { BlockTemplatesSection, BlocksSection, PagesSection, PatternsSection, SnippetsSection } from './PushedSections';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const SECTIONS = [
    { name: 'pages', Section: PagesSection, path: '/pages', empty: 'lps page push', error: 'Failed to load pages.' },
    { name: 'patterns', Section: PatternsSection, path: '/registered-patterns', empty: 'lps pattern push', error: 'Failed to load patterns.' },
    { name: 'block templates', Section: BlockTemplatesSection, path: '/child-theme', empty: 'lps theme child push', error: 'Failed to load block templates.' },
    { name: 'dynamic blocks', Section: BlocksSection, path: '/block-files', empty: 'lps block push', error: 'Failed to load dynamic blocks.' },
    { name: 'snippets', Section: SnippetsSection, path: '/snippets', empty: 'lps snippet push', error: 'Failed to load snippets.' },
];

const EMPTY_CHILD = { exists: false, active: false, stylesheet: 'tt5-loopress', templates: [], parts: [], customized: [] };

describe.each(SECTIONS)('$name section', ({ Section, path, empty, error }) => {
    beforeEach(() => {
        apiFetchMock.mockReset();
    });

    test('shows a skeleton while loading, from the endpoint its list command calls', () => {
        apiFetchMock.mockReturnValue(new Promise(() => {}));
        render(<Section />, { wrapper });
        expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);
        expect(apiFetchMock).toHaveBeenCalledWith(path);
    });

    test('says how to push some when empty', async () => {
        apiFetchMock.mockResolvedValue(path === '/child-theme' ? EMPTY_CHILD : []);
        render(<Section />, { wrapper });
        expect(await screen.findByText(empty, { selector: 'p code' })).toBeInTheDocument();
    });

    test('shows the server message when the fetch fails', async () => {
        apiFetchMock.mockRejectedValue(new ApiError('Internal Server Error', undefined, 500));
        render(<Section />, { wrapper });
        expect(await screen.findByText('Internal Server Error')).toBeInTheDocument();
    });

    test('falls back to its own text when the error has no message', async () => {
        apiFetchMock.mockRejectedValue(new Error(''));
        render(<Section />, { wrapper });
        expect(await screen.findByText(error)).toBeInTheDocument();
    });
});

describe('pushed sections rows', () => {
    beforeEach(() => {
        apiFetchMock.mockReset();
    });

    test('pages link to the page with their slug and status', async () => {
        apiFetchMock.mockResolvedValue([{ slug: 'legal-notice', title: 'Legal notice', status: 'draft', link: 'https://example.test/legal-notice/' }]);
        render(<PagesSection />, { wrapper });
        expect(await screen.findByRole('link', { name: 'Legal notice' })).toHaveAttribute('href', 'https://example.test/legal-notice/');
        expect(screen.getByText('legal-notice')).toBeInTheDocument();
        expect(screen.getByText('Draft')).toBeInTheDocument();
    });

    test('patterns list only the Loopress ones, with their conflicts', async () => {
        apiFetchMock.mockResolvedValue([
            { slug: 'bakery/hero', label: 'Hero', managed: true, conflict: false },
            { slug: 'bakery/footer', label: 'Footer', managed: false, conflict: true },
            { slug: 'twentytwentyfive/banner', label: 'Banner', managed: false, conflict: false },
        ]);
        render(<PatternsSection />, { wrapper });
        expect(await screen.findByText('Hero')).toBeInTheDocument();
        expect(screen.getByText('Conflict')).toBeInTheDocument();
        expect(screen.queryByText('Banner')).toBeNull();
    });

    test('block templates list templates and parts, flagging Site Editor edits', async () => {
        apiFetchMock.mockResolvedValue({
            ...EMPTY_CHILD,
            exists: true,
            active: true,
            templates: [{ slug: 'single-product' }],
            parts: [{ slug: 'header' }],
            customized: ['parts/header'],
        });
        render(<BlockTemplatesSection />, { wrapper });
        expect(await screen.findByText('single-product')).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: 'Template' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: 'Part' })).toBeInTheDocument();
        expect(screen.getByText('Edited in the Site Editor')).toBeInTheDocument();
        expect(screen.getByText('tt5-loopress')).toBeInTheDocument();
    });

    test('dynamic blocks show their files and load or render errors', async () => {
        apiFetchMock.mockResolvedValue([
            { slug: 'opening-hours', files: { 'block.json': '{}', 'render.php': '<?php' } },
            { slug: 'broken', files: { 'render.php': '<?php' }, error: 'block.json missing', runtimeError: { at: '2026-12-01T10:00:00+00:00', message: 'boom' } },
        ]);
        render(<BlocksSection />, { wrapper });
        expect(await screen.findByText('loopress/opening-hours')).toBeInTheDocument();
        expect(screen.getByText('block.json, render.php')).toBeInTheDocument();
        expect(screen.getByText('Not registered')).toHaveAttribute('title', 'block.json missing');
        expect(screen.getByText('Render failed')).toBeInTheDocument();
    });

    test('snippets show their type and whether they are active', async () => {
        apiFetchMock.mockResolvedValue([
            { id: 3, name: 'Tracking pixel', type: 'html', active: true },
            { id: 4, name: 'Old banner', type: 'css', active: false },
        ]);
        render(<SnippetsSection />, { wrapper });
        expect(await screen.findByText('Tracking pixel')).toBeInTheDocument();
        expect(screen.getByText('Active')).toBeInTheDocument();
        expect(screen.getByText('Inactive')).toBeInTheDocument();
    });

    test('snippets read as a note, not an error, when no snippet plugin is active', async () => {
        apiFetchMock.mockRejectedValue(new ApiError('No supported snippet plugin is active', undefined, 409));
        render(<SnippetsSection />, { wrapper });
        expect(await screen.findByText('No supported snippet plugin is active.')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
    });
});
