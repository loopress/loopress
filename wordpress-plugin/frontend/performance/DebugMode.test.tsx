import { afterEach, expect, test, vi } from 'vitest';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DebugMode } from './DebugMode';

afterEach(() => vi.useRealTimers());

test('asks the server again once debug mode is over, or the toggle would stay on', () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    render(<QueryClientProvider client={client}><DebugMode debug={{ until: 1, secondsLeft: 60, locked: false, timed: true }} /></QueryClientProvider>);

    vi.advanceTimersByTime(60_000);
    expect(invalidate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['performance'] });
});
