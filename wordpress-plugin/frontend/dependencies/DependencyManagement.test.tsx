import { afterEach, describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DependencyManagement } from './DependencyManagement';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

if (typeof window !== 'undefined') {
    (window as any).loopressData = {
        apiUrl: 'http://localhost/wp-json/loopress/v1',
        nonce: 'test-nonce',
        autoloadError: null,
        phpVersion: '8.2.29',
    };
}

function makeWrapper(installedPackages: unknown[] = []) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['installed-packages'], installedPackages);
    return function Wrapper({ children }: { children: React.ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
}

describe('DependencyManagement', () => {
    const originalData = window.loopressData;

    beforeEach(() => {
        apiFetchMock.mockReset();
    });

    afterEach(() => {
        window.loopressData = originalData;
    });

    test('renders the add and installed packages sections', () => {
        render(<DependencyManagement />, { wrapper: makeWrapper() });

        expect(screen.getByText('Add a package')).toBeInTheDocument();
        expect(screen.getByLabelText(/search a composer package/i)).toBeInTheDocument();
        expect(screen.getByText('Installed packages')).toBeInTheDocument();
    });

    test('shows no install notice before any install attempt', () => {
        render(<DependencyManagement />, { wrapper: makeWrapper() });

        expect(screen.queryByText(/installed successfully/i)).toBeNull();
        expect(screen.queryByText(/Failed to install/i)).toBeNull();
    });

    test('lists installed packages with their locked version', () => {
        render(<DependencyManagement />, {
            wrapper: makeWrapper([
                { name: 'guzzlehttp/guzzle', version: '7.8.1', constraint: '^7.0' },
            ]),
        });

        expect(screen.getByText('guzzlehttp/guzzle')).toBeInTheDocument();
        expect(screen.getByText('7.8.1')).toBeInTheDocument();
    });

    test('says deployment is the way when file modifications are disabled', () => {
        window.loopressData = { ...window.loopressData, composerWritable: false, fileModsAllowed: false };
        render(<DependencyManagement />, { wrapper: makeWrapper([]) });

        expect(screen.getByText(/File modifications are disabled/i)).toBeInTheDocument();
        expect(screen.queryByText(/lps composer push/i)).toBeNull();
    });

    test('drops the search and every action when composer is not writable', () => {
        window.loopressData = { ...window.loopressData, composerWritable: false };
        render(<DependencyManagement />, {
            wrapper: makeWrapper([{ name: 'guzzlehttp/guzzle', version: '7.8.1' }]),
        });

        expect(screen.getByText(/Dependencies are read-only here/i)).toBeInTheDocument();
        expect(screen.queryByLabelText(/search a composer package/i)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
        expect(screen.getByText('guzzlehttp/guzzle')).toBeInTheDocument();
    });

    // What AdminPageModule prints on a production site: the data as JSON, booleans kept.
    test('reads the flags the server prints on a production site', () => {
        const printed = JSON.parse('{"environment":"production","fileModsAllowed":true,"composerWritable":false}') as Partial<Window['loopressData']>;
        window.loopressData = { ...window.loopressData, ...printed };
        render(<DependencyManagement />, {
            wrapper: makeWrapper([{ name: 'guzzlehttp/guzzle', version: '7.8.1' }]),
        });

        expect(screen.getByText(/Dependencies are read-only here/i)).toBeInTheDocument();
        expect(screen.queryByText('Add a package')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    });
});
