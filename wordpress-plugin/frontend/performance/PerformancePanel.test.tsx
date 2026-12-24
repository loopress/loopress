import { describe, expect, test } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PerformancePanel } from './PerformancePanel';

const line = (route: string) => JSON.stringify({ time: '2026-12-22T20:33:02Z', reasons: ['slow'], kind: 'rest', method: 'GET', uri: '/', route, ms: 300, queries: 20, code: [] });

const failing = JSON.stringify({
    time: '2026-12-22T20:33:02Z', reasons: ['exception'], kind: 'rest', method: 'GET', uri: '/', route: '/loopress/v1/pushes', ms: 30, queries: 2, code: [],
    errors: [{ type: 'TypeError', file: 'hooks/title.php', line: 42, label: 'filter title.php::clean', count: 3 }],
});

function wrapper({ children, lines = [], profiling = true }: { children: React.ReactNode; lines?: string[]; profiling?: boolean }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const profile = {
        sources: [{ id: 'profile', path: '/wp-content/loopress/logs/profile.php', size: 1024 }],
        source: 'profile',
        profiling,
        debug: { until: null, secondsLeft: null, locked: false, timed: false },
        lines: [line('/loopress/v1/logs'), line('/loopress-api/v1/catalog'), ...lines],
    };
    // No sample log yet: the server answers with the first one, which must not count as traffic.
    client.setQueryData(['profile-sample-rate'], { sampleRate: 'auto', current: 0.25 });
    for (const source of ['profile', 'sample']) client.setQueryData(['logs', source], profile);
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('PerformancePanel', () => {
    test('hides the plugin\'s own requests by default, never the site\'s loopress-api routes', () => {
        render(<PerformancePanel />, { wrapper });

        expect(screen.getAllByText('rest GET /loopress-api/v1/catalog').length).toBeGreaterThan(0);
        expect(screen.queryByText('rest GET /loopress/v1/logs')).toBeNull();
        // Why each row is there: the line's reasons, counted.
        expect(screen.getAllByText('slow ×1').length).toBeGreaterThan(0);

        expect(screen.queryByText('File and line')).toBeNull();

        expect(screen.getByText(/^No sampled request yet/)).toBeTruthy();

        expect(screen.queryByRole('combobox')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Sampled requests' }));
        expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('auto');
        expect(screen.getByText(/Now: 25% of requests\.$/)).toBeTruthy();

        expect((screen.getByLabelText(/^Debug mode/) as HTMLInputElement).checked).toBe(false);

        fireEvent.click(screen.getByLabelText('Hide Loopress requests (1 hidden)'));
        expect(screen.getAllByText('rest GET /loopress/v1/logs').length).toBeGreaterThan(0);
    });

    test('links to the setting when profiling is off', () => {
        render(<PerformancePanel />, { wrapper: ({ children }) => wrapper({ children, profiling: false }) });

        expect(screen.getByRole('link', { name: 'Turn it on in Settings' }).getAttribute('href')).toBe('#settings');
        // The existing logs stay readable.
        expect(screen.getAllByText('rest GET /loopress-api/v1/catalog').length).toBeGreaterThan(0);
    });

    test('lists the errors, one on a Loopress request included', () => {
        render(<PerformancePanel />, { wrapper: ({ children }) => wrapper({ children, lines: [failing] }) });

        expect(screen.getByText('hooks/title.php:42')).toBeTruthy();
        expect(screen.getByText('filter title.php::clean')).toBeTruthy();
        expect(screen.getByText('at least 3 times')).toBeTruthy();
    });
});
