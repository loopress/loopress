import { expect, test } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LogsPanel } from './LogsPanel';

test('shows the log newest first, and only the lines the filter matches', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['logs', null], {
        sources: [{ id: 'php', path: '/wp-content/debug.log', size: 1024 }],
        source: 'php',
        profiling: false,
        debug: { until: null, secondsLeft: null, locked: false, timed: false },
        lines: ['PHP Notice: first', 'PHP Fatal error: second'],
    });
    const { container } = render(<QueryClientProvider client={client}><LogsPanel /></QueryClientProvider>);
    expect(container.querySelector('pre')?.textContent).toBe('PHP Fatal error: second\nPHP Notice: first');

    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'fatal' } });
    expect(container.querySelector('pre')?.textContent).toBe('PHP Fatal error: second');
});
