import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Overview } from './Overview';
import { NOT_TRACKED } from '../helpers';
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
        expect(screen.getByText('Not tracked')).toHaveAttribute('title', NOT_TRACKED);
        expect(screen.getByText('lps acf rollback')).toBeInTheDocument();
        expect(screen.getByText('lps option rollback')).toBeInTheDocument();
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
        const banner = screen.getByText(/ACF changed on this site since the last push/);
        expect(banner).toHaveTextContent('pull to keep the change, push to undo it, or put back the version before the last push with lps acf rollback.');
    });

    test('names the generic rollback command when several resources drifted', () => {
        render(<Overview />, {
            wrapper: wrapperWith({
                entries: [acfPush],
                resources: [
                    { resource: 'acf:push', label: 'ACF', command: 'lps acf push', lastPush: acfPush, drift: true },
                    { resource: 'theme:child:push', label: 'Block templates', command: 'lps theme child push', lastPush: acfPush, drift: true },
                ],
            }),
        });

        expect(screen.getByText('lps <resource> rollback')).toBeInTheDocument();
        expect(screen.getByText('lps theme child rollback')).toBeInTheDocument();
    });
});
