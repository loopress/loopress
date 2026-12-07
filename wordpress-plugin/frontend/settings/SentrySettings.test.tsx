import { describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

import { SentrySettings } from './SentrySettings';

function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('SentrySettings', () => {
    test('reflects the stored value and lets an admin flip it', async () => {
        apiFetchMock.mockImplementation(async (path: string, options?: RequestInit) => {
            if (!options) return { enabled: false };
            return { enabled: JSON.parse(options.body as string).enabled };
        });

        render(<SentrySettings />, { wrapper });

        const toggle = await screen.findByLabelText(/Send crash reports to Loopress/i);
        expect(toggle).not.toBeChecked();

        const user = userEvent.setup();
        await user.click(toggle);

        await waitFor(() => {
            expect(apiFetchMock).toHaveBeenCalledWith('/sentry/consent', {
                method: 'PUT',
                body: JSON.stringify({ enabled: true }),
            });
        });
        await waitFor(() => expect(toggle).toBeChecked());
    });

    test('says the question is still open while nothing has been decided', async () => {
        apiFetchMock.mockResolvedValue({ enabled: null });

        render(<SentrySettings />, { wrapper });

        expect(await screen.findByText(/^Not decided yet\./)).toBeInTheDocument();
        expect(screen.queryByText(/Off by default/)).toBeNull();
    });

    test('drops the open question once decided', async () => {
        apiFetchMock.mockResolvedValue({ enabled: false });

        render(<SentrySettings />, { wrapper });

        await waitFor(() => expect(screen.getByLabelText(/Send crash reports to Loopress/i)).toBeEnabled());
        expect(screen.queryByText(/Not decided yet/)).toBeNull();
    });
});
