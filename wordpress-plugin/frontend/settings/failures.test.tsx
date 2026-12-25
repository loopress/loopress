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

    test.each([
        ['crash reports', SentrySettings, { enabled: false }, () => screen.findByLabelText(/Send crash reports/i), 'Failed to save the crash reports setting. (HTTP 500)'],
        ['usage statistics', UsageStatsSettings, { enabled: false }, () => screen.findByLabelText(/Send anonymous usage/i), 'Failed to save the usage statistics setting. (HTTP 500)'],
        ['console', SiteReportSettings, { connected: true, token: 'x', url: 'a', connectedUrl: 'a' }, () => screen.findByRole('button', { name: 'Disconnect' }), 'Failed to disconnect from the console. (HTTP 500)'],
    ])('%s: a bare HTTP status names what failed, and the setting is read again', async (_name, Setting, data, control, message) => {
        apiFetchMock.mockImplementation(async (_path: string, options?: RequestInit) => {
            if (options) throw new ApiError('HTTP 500', undefined, 500);
            return data;
        });
        render(<Setting />, { wrapper });

        const element = await control();
        await waitFor(() => expect(element).toBeEnabled());
        apiFetchMock.mockClear();
        await userEvent.setup().click(element);

        // The notice also sends its text to the screen reader region.
        expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
        // The write, then a read.
        await waitFor(() => expect(apiFetchMock).toHaveBeenCalledTimes(2));
    });

    test('a consent answer', async () => {
        refuseWrites({ enabled: null });
        render(<SentryConsentAlert />, { wrapper });

        await userEvent.setup().click(await screen.findByRole('button', { name: 'No thanks' }));

        expect(await screen.findByText('Could not confirm that your answer was saved: Disk is full')).toBeInTheDocument();
    });

    test('the reset', async () => {
        refuseWrites({ enabled: false });
        window.confirm = vi.fn().mockReturnValue(true);
        render(<SettingsPanel />, { wrapper });

        await userEvent.setup().click(screen.getByRole('button', { name: 'Reset all settings to default' }));

        expect(await screen.findByText('Could not confirm that the settings were reset: Disk is full')).toBeInTheDocument();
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
