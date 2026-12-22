import { describe, expect, test } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LogsPanel } from './LogsPanel';

const line = (uri: string) => JSON.stringify({ reasons: ['slow'], kind: 'rest', method: 'GET', uri, ms: 300, queries: 20, code: [] });

function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['logs', null], {
        sources: [{ id: 'profile', path: '/wp-content/loopress/logs/profile.php', size: 1024 }],
        source: 'profile',
        profiling: true,
        lines: [line('/wp-json/loopress/v1/logs'), line('/wp-json/loopress-api/v1/catalog')],
    });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('LogsPanel', () => {
    test('hides the plugin\'s own requests by default, never the site\'s loopress-api routes', () => {
        render(<LogsPanel />, { wrapper });

        expect(screen.getAllByText('rest GET /wp-json/loopress-api/v1/catalog').length).toBeGreaterThan(0);
        expect(screen.queryByText('rest GET /wp-json/loopress/v1/logs')).toBeNull();
        // Why each row is there: the line's reasons, counted.
        expect(screen.getAllByText('slow ×1').length).toBeGreaterThan(0);

        fireEvent.click(screen.getByLabelText('Hide Loopress requests (1 hidden)'));
        expect(screen.getAllByText('rest GET /wp-json/loopress/v1/logs').length).toBeGreaterThan(0);
    });
});
