import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api')>();
    return { ...actual, apiFetch: apiFetchMock };
});

import { SettingsPanel } from './SettingsPanel';

const recount = vi.fn();

beforeEach(() => {
    recount.mockReset();
    apiFetchMock.mockResolvedValue({ enabled: null });
    window.confirm = vi.fn().mockReturnValue(true);
    window.addEventListener('loopress:notifications-changed', recount);
});

afterEach(() => {
    window.removeEventListener('loopress:notifications-changed', recount);
});

// The badge of the menu counts the questions not answered yet (assets/notifications.js).
test.each([
    ['the crash reports switch', () => screen.getByLabelText(/Send crash reports to Loopress/i)],
    ['the usage statistics switch', () => screen.getByLabelText(/Send anonymous usage statistics/i)],
    ['the reset', () => screen.getByRole('button', { name: 'Reset all settings to default' })],
])('%s tells the badge to count again', async (_name, control) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SettingsPanel /></QueryClientProvider>);
    await waitFor(() => expect(control()).toBeEnabled());

    await userEvent.setup().click(control());

    await waitFor(() => expect(recount).toHaveBeenCalledOnce());
});
