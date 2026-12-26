import { describe, expect, test } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PerformancePanel } from './PerformancePanel';
import type { ErrorTotal, Performance } from './types';

const total = (key: string) => ({ key, count: 1, totalMs: 300, maxMs: 300, queries: 20, slow: 1, failed: 0, interrupted: 0, maxMemoryMb: 0, httpCalls: 0, httpMs: 0 });
const SITE = 'rest GET /loopress-api/v1/catalog';
const OWN = 'rest GET /loopress/v1/logs';

const failing: ErrorTotal = { key: 'e', type: 'TypeError', file: 'hooks/title.php', line: 42, label: 'filter title.php::clean', count: 3, last: null };

function wrapper({ children, errors = [], profiling = true }: { children: React.ReactNode; errors?: ErrorTotal[]; profiling?: boolean }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const performance: Performance = {
        profiling,
        debug: { until: null, secondsLeft: null, locked: false, timed: false },
        hidden: 1,
        periods: { slow: null, sampled: null },
        endpoints: [total(SITE)], code: [], traffic: [], queries: [], hosts: [], errors,
    };
    client.setQueryData(['profile-sample-rate'], { sampleRate: 'auto', current: 0.25 });
    client.setQueryData(['performance', false], performance);
    client.setQueryData(['performance', true], { ...performance, hidden: 0, endpoints: [total(SITE), total(OWN)] });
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
        render(<PerformancePanel />, { wrapper: ({ children }) => wrapper({ children, errors: [failing] }) });

        expect(screen.getByText('hooks/title.php:42')).toBeTruthy();
        expect(screen.getByText('filter title.php::clean')).toBeTruthy();
        expect(screen.getByText('at least 3 times')).toBeTruthy();
    });
});
