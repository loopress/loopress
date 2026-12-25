import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('./api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

function stubQuietEndpoints() {
    apiFetchMock.mockImplementation(async (path: string) => {
        if (path === '/pushes') return { entries: [], resources: [] };
        if (path === '/composer/diagnostics') {
            return { php_version: '8.2.29', platform_php: '8.2.29', issues: [] };
        }
        if (path === '/composer/audit') {
            return { advisories: {}, abandoned: {} };
        }
        if (path === '/composer/installed') {
            return [];
        }
        if (path === '/composer/outdated') {
            return [];
        }
        if (path === '/api-files') {
            return [];
        }
        if (path === '/apps') {
            return [];
        }
        if (path === '/hook-files') {
            return [];
        }
        return {};
    });
}

function renderApp(autoloadError: string | null, overrides: Partial<Window['loopressData']> = {}) {
    window.loopressData = {
        apiUrl: 'http://localhost/wp-json/loopress/v1',
        nonce: 'test-nonce',
        autoloadError,
        phpVersion: '8.2.29',
        pluginVersion: '2026.7.0',
        sourceCheckout: false,
        environment: 'production',
        restUrl: 'http://localhost/wp-json/',
        siteUrl: 'http://localhost',
        fileModsAllowed: true,
        composerWritable: true,
        ...overrides,
    };

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    // App reads window.loopressData at module scope, so it must be imported
    // after loopressData is set; resetModules makes each render independent.
    return import('./App').then(({ default: App }) =>
        render(
            <QueryClientProvider client={client}>
                <App />
            </QueryClientProvider>,
        ),
    );
}

describe('App', () => {
    beforeEach(() => {
        vi.resetModules();
        apiFetchMock.mockReset();
        stubQuietEndpoints();
        window.location.hash = '';
    });

    test('shows "dev" instead of the stale committed version when running from the repo', async () => {
        await renderApp(null, { sourceCheckout: true });

        expect(screen.getByText('Full dev')).toBeInTheDocument();
    });

    test('renders the Loopress Full heading without a repair notice when the autoload is healthy', async () => {
        await renderApp(null);

        expect(screen.getByRole('heading', { name: 'Loopress' })).toBeInTheDocument();
        expect(screen.getByText('Full v2026.7.0')).toBeInTheDocument();
        expect(screen.getByText('Production')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Overview', current: 'page' })).toBeInTheDocument();
        expect(within(screen.getByRole('navigation', { name: 'Loopress sections' })).getAllByRole('link').map((tab) => tab.textContent)).toEqual(['Overview', 'Config', 'Code', 'Dependencies', 'Performance', 'Logs', 'Settings']);
        expect(await screen.findByText('Connect your repository')).toBeInTheDocument();
        expect(screen.queryByText(/Repairing dependencies/i)).toBeNull();
        expect(apiFetchMock).not.toHaveBeenCalledWith('/composer/repair', expect.anything());
    });

    test('asks both consent questions, and offers the update check, whichever tab is open', async () => {
        const quiet = apiFetchMock.getMockImplementation()!;
        apiFetchMock.mockImplementation(async (path: string) => (path.endsWith('/consent') ? { enabled: null } : quiet(path)));
        window.location.hash = '#settings';

        await renderApp(null);

        expect(await screen.findByText('Send crash reports to Loopress?')).toBeInTheDocument();
        expect(await screen.findByText('Send anonymous usage statistics to Loopress?')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Check for updates' })).toBeInTheDocument();
    });

    test('announces the next minimum PHP to a site below it', async () => {
        await renderApp(null, { nextPhp: { version: '8.3', from: 'January 2027', securityEnd: 'December 31, 2026' } });

        expect(screen.getByText('Loopress will need PHP 8.3 from its first release of January 2027')).toBeInTheDocument();
    });

    test('repeats at the top of Overview what another tab warns about', async () => {
        const quiet = apiFetchMock.getMockImplementation()!;
        apiFetchMock.mockImplementation(async (path: string) =>
            path === '/composer/audit' ? { advisories: {}, abandoned: { 'acme/tool': null } } : quiet(path),
        );

        await renderApp(null);

        expect(await screen.findByText(/acme\/tool/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Overview', current: 'page' })).toBeInTheDocument();
    });

    test('the Code tab has a section for everything pushed as code', async () => {
        window.location.hash = '#code';

        await renderApp(null);

        await screen.findByRole('heading', { name: 'Snippets' });
        expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
            'REST routes', 'Hooks', 'Single-page apps', 'Pages', 'Patterns', 'Block templates', 'Dynamic blocks', 'Snippets',
        ]);
    });

    test('triggers the auto-repair flow when the autoload is broken', async () => {
        await renderApp('vendor/autoload.php is corrupted');

        await waitFor(() => {
            expect(apiFetchMock).toHaveBeenCalledWith('/composer/repair', { method: 'POST' });
        });

        await waitFor(() => {
            expect(screen.getByText(/Dependencies repaired successfully/i)).toBeInTheDocument();
        });
    });

    test('reports a failed auto-repair', async () => {
        apiFetchMock.mockImplementation(async (path: string) => {
        if (path === '/pushes') return { entries: [], resources: [] };
            if (path === '/composer/repair') {
                throw new Error('composer install failed');
            }
            if (path === '/composer/diagnostics') {
                return { php_version: '8.2.29', platform_php: '8.2.29', issues: [] };
            }
            if (path === '/composer/audit') {
                return { advisories: {}, abandoned: {} };
            }
            return [];
        });

        await renderApp('vendor/autoload.php is corrupted');

        await waitFor(() => {
            expect(screen.getByText(/Auto-repair failed: vendor\/autoload.php is corrupted/i)).toBeInTheDocument();
        });
    });

    test('renders a Code tab that shows uploaded route files', async () => {
        apiFetchMock.mockImplementation(async (path: string) => {
        if (path === '/pushes') return { entries: [], resources: [] };
            if (path === '/api-files') {
                return [{ filename: 'hello-world', content: '<?php' }];
            }
            if (path === '/composer/diagnostics') {
                return { php_version: '8.2.29', platform_php: '8.2.29', issues: [] };
            }
            if (path === '/composer/audit') {
                return { advisories: {}, abandoned: {} };
            }
            if (path === '/composer/installed' || path === '/composer/outdated') {
                return [];
            }
            return [];
        });

        await renderApp(null);

        await screen.findByRole('heading', { name: 'Loopress' });

        const user = userEvent.setup();
        await user.click(screen.getByRole('link', { name: 'Code' }));

        expect(await screen.findByText('hello-world.php')).toBeInTheDocument();
        expect(screen.getByText('loopress-api/v1/hello-world')).toBeInTheDocument();
    });

    test('renders a Code tab that lists deployed single-page apps', async () => {
        apiFetchMock.mockImplementation(async (path: string) => {
        if (path === '/pushes') return { entries: [], resources: [] };
            if (path === '/apps') {
                return [
                    {
                        name: 'search',
                        buildId: '9f2a1c7b4e10',
                        routing: 'hash',
                        deployedAt: '2026-08-30T12:00:00+00:00',
                        fileCount: 3,
                        totalBytes: 2048,
                        committed: true,
                    },
                ];
            }
            if (path === '/composer/diagnostics') {
                return { php_version: '8.2.29', platform_php: '8.2.29', issues: [] };
            }
            if (path === '/composer/audit') {
                return { advisories: {}, abandoned: {} };
            }
            if (path === '/composer/installed' || path === '/composer/outdated') {
                return [];
            }
            return [];
        });

        await renderApp(null);

        await screen.findByRole('heading', { name: 'Loopress' });

        const user = userEvent.setup();
        await user.click(screen.getByRole('link', { name: 'Code' }));

        expect(await screen.findByText('search')).toBeInTheDocument();
        expect(screen.getByText('9f2a1c7b4e10')).toBeInTheDocument();
        expect(screen.getAllByText('[loopress_app name="search"]')[0]).toBeInTheDocument();
    });

    test('renders a Code tab that also lists uploaded hook files with their bindings', async () => {
        apiFetchMock.mockImplementation(async (path: string) => {
        if (path === '/pushes') return { entries: [], resources: [] };
            if (path === '/hook-files') {
                return [{ filename: 'content-filters', content: '<?php', hooks: [{ type: 'action', hook: 'init', recurrence: null }] }];
            }
            if (path === '/composer/diagnostics') {
                return { php_version: '8.2.29', platform_php: '8.2.29', issues: [] };
            }
            if (path === '/composer/audit') {
                return { advisories: {}, abandoned: {} };
            }
            if (path === '/composer/installed' || path === '/composer/outdated') {
                return [];
            }
            return [];
        });

        await renderApp(null);

        await screen.findByRole('heading', { name: 'Loopress' });

        const user = userEvent.setup();
        await user.click(screen.getByRole('link', { name: 'Code' }));

        expect(await screen.findByText('content-filters.php')).toBeInTheDocument();
        expect(screen.getByText('action: init')).toBeInTheDocument();
    });

    test('reflects the active outer tab in the URL hash', async () => {
        await renderApp(null);
        await screen.findByRole('heading', { name: 'Loopress' });

        const user = userEvent.setup();
        await user.click(screen.getByRole('link', { name: 'Settings' }));

        expect(window.location.hash).toBe('#settings');
    });

    test('selecting a link shows its panel, and the hash follows back and forward', async () => {
        await renderApp(null);
        const user = userEvent.setup();

        await user.click(screen.getByRole('link', { name: 'Settings' }));
        expect(await screen.findByRole('link', { name: 'Settings', current: 'page' })).toBeInTheDocument();

        window.location.hash = '#config';
        expect(await screen.findByRole('link', { name: 'Config', current: 'page' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Settings', current: 'page' })).not.toBeInTheDocument();
    });

    test('opens directly on the tab named in the URL hash', async () => {
        window.location.hash = '#code';

        await renderApp(null);

        expect(await screen.findByRole('link', { name: 'Code', current: 'page' })).toBeInTheDocument();
    });

    test('does not auto-repair, and says why, when composer is not writable', async () => {
        await renderApp('vendor/autoload.php is corrupted', { composerWritable: false });

        expect(await screen.findByText(/Dependencies cannot be repaired from wp-admin on this site, run composer install/i)).toBeInTheDocument();
        expect(apiFetchMock).not.toHaveBeenCalledWith('/composer/repair', expect.anything());
        expect(screen.queryByLabelText('Search a Composer package')).toBeNull();
    });
});
