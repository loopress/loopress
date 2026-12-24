import { describe, expect, test, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('./api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

function renderApp() {
    window.loopressData = {
        apiUrl: 'http://localhost/wp-json/loopress/v1',
        nonce: 'test-nonce',
        autoloadError: null,
        phpVersion: '8.2.29',
        pluginVersion: '2026.7.0',
        sourceCheckout: false,
        environment: 'staging',
        restUrl: 'http://localhost/wp-json/',
        siteUrl: 'http://localhost',
    };

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    // LightApp reads window.loopressData at module scope, so it must be imported
    // after loopressData is set; resetModules makes each render independent.
    return import('./LightApp').then(({ default: LightApp }) =>
        render(
            <QueryClientProvider client={client}>
                <LightApp />
            </QueryClientProvider>,
        ),
    );
}

describe('LightApp', () => {
    beforeEach(() => {
        vi.resetModules();
        apiFetchMock.mockReset().mockResolvedValue({ entries: [], resources: [] });
        window.location.hash = '';
    });

    test('renders the Loopress heading with the edition, version and environment', async () => {
        await renderApp();

        expect(screen.getByRole('heading', { name: 'Loopress' })).toBeInTheDocument();
        expect(screen.getByText('Light v2026.7.0')).toBeInTheDocument();
        expect(screen.getByText('Staging')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Overview', current: 'page' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Config' })).toBeInTheDocument();
    });

    test('navigates between two links only', async () => {
        await renderApp();

        const nav = screen.getByRole('navigation', { name: 'Loopress sections' });
        expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Overview', 'Config']);
    });

    test('points the user at the CLI pairing flow', async () => {
        await renderApp();

        expect(await screen.findByText('Connect your repository')).toBeInTheDocument();
        expect(screen.getByText(/lps project config/, { selector: 'pre' })).toBeInTheDocument();
    });

    test('the Overview says which declarations were skipped, the Config tab lists them', async () => {
        apiFetchMock.mockImplementation(async (path: string) => {
            if (path === '/pushes') return { entries: [], resources: [] };
            return path === '/registered-roles' ? [{ slug: 'reviewer', name: 'Reviewer', source: 'theme', conflict: true }] : [];
        });
        await renderApp();

        expect(await screen.findByText(/^Role reviewer: already registered/)).toBeInTheDocument();

        await userEvent.click(screen.getByRole('link', { name: 'Config' }));

        expect(await screen.findByRole('heading', { name: 'Roles' })).toBeInTheDocument();
        expect(screen.queryByText('Connect your repository')).toBeNull();
    });

    test('the intro names what the Config tab lists, and links options to the docs', async () => {
        await renderApp();

        expect(screen.getByRole('link', { name: 'options' })).toHaveAttribute('href', 'https://docs.loopress.dev/options/');
    });
});
