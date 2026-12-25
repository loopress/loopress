import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PackageSearch } from './PackageSearch';
import type { PackageVersion } from '../types';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

// Provide minimal window.loopressData so components don't throw
if (typeof window !== 'undefined') {
    (window as any).loopressData = {
        apiUrl: 'http://localhost/wp-json/loopress/v1',
        nonce: 'test-nonce',
        autoloadError: null,
        phpVersion: '8.2.29',
    };
}

function makeWrapper() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: React.ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
}

describe('PackageSearch', () => {
    test('renders the search input', () => {
        render(<PackageSearch onInstall={async () => {}} disabled={false} />, { wrapper: makeWrapper() });
        expect(screen.getByLabelText(/search a composer package/i)).toBeInTheDocument();
    });

    test('renders placeholder text', () => {
        render(<PackageSearch onInstall={async () => {}} disabled={false} />, { wrapper: makeWrapper() });
        expect(screen.getByPlaceholderText(/guzzlehttp\/guzzle/i)).toBeInTheDocument();
    });

    test('shows no install button before a package is selected', () => {
        render(<PackageSearch onInstall={async () => {}} disabled={false} />, { wrapper: makeWrapper() });
        expect(screen.queryByRole('button', { name: /Install/i })).toBeNull();
    });
});

describe('PackageSearch: version picker', () => {
    const NEEDS_NEWER_PHP: PackageVersion = { version: '9.0.0', php_compatible: false, php_constraint: '>=8.4' };
    const RUNS_HERE: PackageVersion = { version: '8.5.0', php_compatible: true, php_constraint: '>=8.1' };
    const OLDER: PackageVersion = { version: '8.4.0', php_compatible: true, php_constraint: '>=8.1' };

    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ results: [{ name: 'acme/tool', description: 'A tool' }] })));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    async function pickPackage(versions: PackageVersion[], { disabled = false } = {}) {
        apiFetchMock.mockResolvedValue(versions);
        const onInstall = vi.fn(async () => {});
        const user = userEvent.setup();
        render(<PackageSearch onInstall={onInstall} disabled={disabled} />, { wrapper: makeWrapper() });
        // Pasted: the search field is controlled, typing letter by letter would only keep the last one.
        await user.click(screen.getByLabelText(/search a composer package/i));
        await user.paste('acme');
        await user.click(await screen.findByRole('button', { name: 'acme/tool' }));
        await waitFor(() => expect(screen.queryByText('Fetching versions…')).toBeNull());

        return { user, onInstall };
    }

    test('installs the newest version this server can run unless another one is picked', async () => {
        const { user, onInstall } = await pickPackage([NEEDS_NEWER_PHP, RUNS_HERE, OLDER]);

        await user.click(screen.getByRole('button', { name: 'Install 8.5.0' }));
        expect(onInstall).toHaveBeenLastCalledWith('acme/tool', '8.5.0');

        await user.selectOptions(screen.getByLabelText('Version'), '8.4.0');
        await user.click(await screen.findByRole('button', { name: 'Install 8.4.0' }));
        expect(onInstall).toHaveBeenLastCalledWith('acme/tool', '8.4.0');
    });

    test('warns about a version that needs a newer PHP, and only about that one', async () => {
        const { user } = await pickPackage([NEEDS_NEWER_PHP, RUNS_HERE]);
        expect(screen.queryByText(/This version requires PHP/)).toBeNull();

        await user.selectOptions(screen.getByLabelText('Version'), '9.0.0');

        expect(screen.getByText('This version requires PHP >=8.4 (your server: PHP 8.2.29)')).toBeInTheDocument();
    });

    test('states no PHP requirement for a package that has none', async () => {
        await pickPackage([{ version: '1.0.0', php_compatible: null, php_constraint: null }]);

        expect(screen.getByRole('option', { name: /PHP compatibility unknown/ })).toBeInTheDocument();
        expect(screen.queryByText(/This version requires PHP/)).toBeNull();
    });

    test('installs nothing while another install runs', async () => {
        await pickPackage([RUNS_HERE], { disabled: true });

        expect(screen.getByRole('button', { name: 'Install 8.5.0' })).toBeDisabled();
    });

    test('says when a package has no stable version, and offers no install', async () => {
        await pickPackage([]);

        expect(screen.getByText('No stable versions found.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled();
    });
});
