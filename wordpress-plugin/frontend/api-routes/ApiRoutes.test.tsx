import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiRoutes } from './ApiRoutes';
import type { ApiFile } from '../types';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

function wrapperWithFiles(files: ApiFile[]) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['api-files'], files);
    return function Wrapper({ children }: { children: React.ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
}

function errorWrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('ApiRoutes', () => {
    beforeEach(() => {
        apiFetchMock.mockReset();
    });

    test('renders "No REST route files uploaded" when the list is empty', () => {
        render(<ApiRoutes />, { wrapper: wrapperWithFiles([]) });
<<<<<<< Updated upstream
        expect(screen.getByText(/No REST route files pushed yet/i)).toBeInTheDocument();
=======
        expect(screen.getByText(/No REST route files uploaded yet/i)).toBeInTheDocument();
>>>>>>> Stashed changes
    });

    test('renders one row per uploaded file with its derived route', () => {
        const files: ApiFile[] = [
            { filename: 'hello-world', content: '<?php' },
            { filename: 'webhook-handler', content: '<?php' },
        ];

        render(<ApiRoutes />, { wrapper: wrapperWithFiles(files) });

        expect(screen.getByText('hello-world.php')).toBeInTheDocument();
        expect(screen.getByText('loopress-api/v1/hello-world')).toBeInTheDocument();
        expect(screen.getByText('webhook-handler.php')).toBeInTheDocument();
        expect(screen.getByText('loopress-api/v1/webhook-handler')).toBeInTheDocument();
    });

    test('shows an error notice when the fetch fails', async () => {
        apiFetchMock.mockRejectedValue(new Error('network error'));
        render(<ApiRoutes />, { wrapper: errorWrapper });
        expect(await screen.findByText('Failed to load REST routes.')).toBeInTheDocument();
    });

    test('shows a load-failure badge and the reason for a file with an error', () => {
        const files: ApiFile[] = [
            { filename: 'broken', content: '<?php', error: 'expected exactly one class declaration, found none' },
        ];

        render(<ApiRoutes />, { wrapper: wrapperWithFiles(files) });

        expect(screen.getByText('Failed to load')).toBeInTheDocument();
        expect(screen.getByText('expected exactly one class declaration, found none')).toBeInTheDocument();
    });

    test('shows no badge for a file that loaded cleanly', () => {
        const files: ApiFile[] = [{ filename: 'hello-world', content: '<?php' }];

        render(<ApiRoutes />, { wrapper: wrapperWithFiles(files) });

        expect(screen.queryByText('Failed to load')).not.toBeInTheDocument();
        expect(screen.queryByText('Public')).not.toBeInTheDocument();
    });

    test('shows a red "Public" badge for a route with no authentication', () => {
        const files: ApiFile[] = [
            { filename: 'open-webhook', content: '<?php', public: true },
            { filename: 'admin-only', content: '<?php' },
        ];

        render(<ApiRoutes />, { wrapper: wrapperWithFiles(files) });

        expect(screen.getByText('Public')).toBeInTheDocument();
        // exactly one badge, on the public route only
        expect(screen.getAllByText('Public')).toHaveLength(1);
    });

    test('opens the namespace form from the gear in the section header', async () => {
        apiFetchMock.mockResolvedValue({ namespace: 'site/v1' });
        render(<ApiRoutes />, { wrapper: wrapperWithFiles([{ filename: 'hello', content: '<?php' }]) });

        expect(screen.queryByLabelText(/REST routes namespace/i)).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Routes namespace' }));
        expect(await screen.findByLabelText(/REST routes namespace/i)).toBeInTheDocument();
    });
});
