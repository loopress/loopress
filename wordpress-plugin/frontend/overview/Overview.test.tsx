import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { apiFetch, ApiError } from '../api';
import { Overview } from './Overview';
import type { PushSummary } from '../types';

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: vi.fn() };
});

function wrapperWith(summary: PushSummary) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['pushes'], summary);
    return function Wrapper({ children }: { children: React.ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
}

const acfPush = { resource: 'acf:push', label: 'ACF', at: '2026-10-09T09:00:00+00:00', user: 'Site Admin', appPassword: 'CI' };

describe('Overview', () => {
    beforeEach(() => {
        window.loopressData = { ...window.loopressData, siteUrl: 'https://example.test' };
    });

    test('shows how to connect the CLI, with this site URL, before the first push', () => {
        render(<Overview />, { wrapper: wrapperWith({ entries: [], resources: [] }) });

        expect(screen.getByText('Connect your repository')).toBeInTheDocument();
        expect(screen.getByText(/lps project config/, { selector: 'pre' }).textContent).toBe(
            'npm install -g @loopress/cli\nlps project config\nlps init\nlps pull',
        );
        expect(screen.getByText('https://example.test')).toBeInTheDocument();
    });

    test('lists each pushed resource with who pushed it and its sync status', () => {
        render(<Overview />, {
            wrapper: wrapperWith({
                entries: [acfPush],
                resources: [
                    { resource: 'acf:push', label: 'ACF', command: 'lps acf push', lastPush: acfPush, drift: false },
                    { resource: 'option:push', label: 'Options', command: 'lps option push', lastPush: { ...acfPush, resource: 'option:push', label: 'Options', appPassword: null }, drift: null },
                ],
            }),
        });

        expect(screen.getByText('lps acf push')).toBeInTheDocument();
        expect(screen.getAllByText('by Site Admin (CI)').length).toBeGreaterThan(0);
        expect(screen.getByText('In sync')).toBeInTheDocument();
        expect(screen.getByText('Not tracked')).toBeInTheDocument();
        expect(screen.queryByText(/changed on this site since the last push/)).toBeNull();
    });

    test('warns about resources changed outside the CLI since their last push', () => {
        render(<Overview />, {
            wrapper: wrapperWith({
                entries: [acfPush],
                resources: [{ resource: 'acf:push', label: 'ACF', command: 'lps acf push', lastPush: acfPush, drift: true }],
            }),
        });

        expect(screen.getByText('Changed since')).toBeInTheDocument();
        expect(screen.getByText(/ACF changed on this site since the last push/)).toBeInTheDocument();
    });

    test('shows the server message when the push history fails, and tries again on demand', async () => {
        const fetchMock = vi.mocked(apiFetch);
        fetchMock.mockRejectedValueOnce(new ApiError('Internal Server Error', undefined, 500));
        fetchMock.mockResolvedValueOnce({ entries: [], resources: [] });
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(<QueryClientProvider client={client}><Overview /></QueryClientProvider>);

        expect(await screen.findByText(/Could not load the push history: Internal Server Error\./)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('Connect your repository')).toBeInTheDocument();
    });

    test('names at most three drifted resources in the banner, then how many more', () => {
        const labels = ['ACF', 'Menus', 'Roles', 'Post types', 'Taxonomies'];
        render(<Overview />, {
            wrapper: wrapperWith({
                entries: [acfPush],
                resources: labels.map((label) => ({
                    resource: `${label}:push`, label, command: 'lps push', lastPush: { ...acfPush, label }, drift: true,
                })),
            }),
        });

        expect(screen.getByText(/^ACF, Menus, Roles and 2 more changed on this site since the last push/)).toBeInTheDocument();
        expect(screen.getAllByText('Changed since')).toHaveLength(5);
    });
});
