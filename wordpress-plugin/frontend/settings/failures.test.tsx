import { beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '../api';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

import { SentryConsentAlert } from './SentryConsentAlert';
import { SentrySettings } from './SentrySettings';
import { SettingsPanel } from './SettingsPanel';
import { SiteReportSettings } from './SiteReportSettings';
import { UsageStatsSettings } from './UsageStatsSettings';

function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

// Reads answer `data`, every write is refused.
function refuseWrites(data: unknown) {
    apiFetchMock.mockImplementation(async (_path: string, options?: RequestInit) => {
        if (options) throw new ApiError('Disk is full', undefined, 500);
        return data;
    });
}

describe('a setting that could not be saved says so', () => {
    beforeEach(() => {
        apiFetchMock.mockReset();
    });

    test('crash reports', async () => {
        refuseWrites({ enabled: false });
        render(<SentrySettings />, { wrapper });

        const toggle = await screen.findByLabelText(/Send crash reports to Loopress/i);
        await waitFor(() => expect(toggle).toBeEnabled());
        await userEvent.setup().click(toggle);

        expect(await screen.findByText('Disk is full')).toBeInTheDocument();
    });

    test('a consent answer', async () => {
        refuseWrites({ enabled: null });
        render(<SentryConsentAlert />, { wrapper });

        await userEvent.setup().click(await screen.findByRole('button', { name: 'No thanks' }));

        expect(await screen.findByText('Your answer was not saved: Disk is full')).toBeInTheDocument();
    });

    test('the reset', async () => {
        refuseWrites({ enabled: false });
        window.confirm = vi.fn().mockReturnValue(true);
        render(<SettingsPanel />, { wrapper });

        await userEvent.setup().click(screen.getByRole('button', { name: 'Reset all settings to default' }));

        expect(await screen.findByText('The settings were not reset: Disk is full')).toBeInTheDocument();
    });

    test('disconnecting from the console', async () => {
        refuseWrites({ connected: true, token: 'lps_site_…cdef', url: 'https://a.test', connectedUrl: 'https://a.test' });
        render(<SiteReportSettings />, { wrapper });

        await userEvent.setup().click(await screen.findByRole('button', { name: 'Disconnect' }));

        expect(await screen.findByText('Disk is full')).toBeInTheDocument();
    });
});

test.each([
    ['crash reports', SentrySettings],
    ['usage statistics', UsageStatsSettings],
    ['console', SiteReportSettings],
])('the %s setting says when it could not be loaded, with a way to try again', async (_name, Setting) => {
    apiFetchMock.mockReset();
    apiFetchMock.mockRejectedValue(new Error('down'));

    render(<Setting />, { wrapper });

    expect(await screen.findByText(/^Failed to load/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
});
