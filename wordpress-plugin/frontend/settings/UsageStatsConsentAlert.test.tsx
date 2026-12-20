import { describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

import { UsageStatsConsentAlert } from './UsageStatsConsentAlert';

function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('UsageStatsConsentAlert', () => {
    test('asks until the admin answers, then disappears', async () => {
        let enabled: boolean | null = null;
        apiFetchMock.mockImplementation(async (_path: string, options?: RequestInit) => {
            if (options) enabled = JSON.parse(options.body as string).enabled;
            return { enabled };
        });

        render(<UsageStatsConsentAlert />, { wrapper });

        await screen.findByText(/Send anonymous usage statistics to Loopress\?/);
        await userEvent.setup().click(screen.getByRole('button', { name: 'No thanks' }));

        await waitFor(() => expect(apiFetchMock).toHaveBeenCalledWith('/usage-stats/consent', { method: 'PUT', body: JSON.stringify({ enabled: false }) }));
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    test('renders nothing once an answer is on record', async () => {
        apiFetchMock.mockResolvedValue({ enabled: true });

        render(<UsageStatsConsentAlert />, { wrapper });

        await waitFor(() => expect(apiFetchMock).toHaveBeenCalled());
        expect(screen.queryByRole('alert')).toBeNull();
    });
});
