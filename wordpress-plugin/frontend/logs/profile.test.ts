import { describe, expect, test } from 'vitest';
import { parseProfileLine, summarize, traffic } from './profile';

const CATALOG = '[22-Dec-2026 19:07:24 UTC] [Loopress profile] rest GET /wp-json/loopress-api/v1/catalog 60.1ms 118 queries db 9.8ms | route Catalog::get x1 total 16.4ms self 16.4ms 93 queries db 8.5ms | loopress boot x1 total 3.6ms self 3.6ms 0 queries db 0.0ms';
const AJAX = '[22-Dec-2026 19:08:00 UTC] [Loopress profile] ajax heartbeat POST /wp-admin/admin-ajax.php 300.0ms 12 queries status 500 mem 41.5MB http 2 250.0ms | action cart.php::count x3 total 40.0ms self 40.0ms 6 queries';

describe('parseProfileLine', () => {
    test('reads the request and each piece of code', () => {
        expect(parseProfileLine(CATALOG)).toEqual({
            context: 'rest', method: 'GET', uri: '/wp-json/loopress-api/v1/catalog', ms: 60.1, queries: 118, dbMs: 9.8,
            status: null, memoryMb: null, httpCalls: 0, httpMs: 0, slow: true, error: false, sampleRate: null,
            entries: [
                { label: 'route Catalog::get', calls: 1, selfMs: 16.4, queries: 93 },
                { label: 'loopress boot', calls: 1, selfMs: 3.6, queries: 0 },
            ],
        });
    });

    test('keeps a multi-word context, and reads status, memory and outgoing calls without SQL time', () => {
        expect(parseProfileLine(AJAX)).toMatchObject({ context: 'ajax heartbeat', method: 'POST', dbMs: null, status: 500, memoryMb: 41.5, httpCalls: 2, httpMs: 250 });
    });

    test('ignores any other log line', () => {
        expect(parseProfileLine('[22-Dec-2026] PHP Warning: something')).toBeNull();
    });
});

describe('summarize', () => {
    test('sums per endpoint and per piece of code, costliest first', () => {
        const requests = [CATALOG, CATALOG, AJAX].map((line) => parseProfileLine(line)!);
        const { byEndpoint, byCode } = summarize(requests);

        expect(byEndpoint[0]).toEqual({ key: 'ajax heartbeat', count: 1, totalMs: 300, maxMs: 300, queries: 12, maxMemoryMb: 41.5, httpCalls: 2, httpMs: 250, errors: 1 });
        expect(byEndpoint[1]).toMatchObject({ key: 'rest GET /wp-json/loopress-api/v1/catalog', count: 2, queries: 236 });
        expect(byCode.map((total) => total.key)).toEqual(['action cart.php::count', 'route Catalog::get', 'loopress boot']);
    });
});

const SAMPLED = (ms: number, reasons = 'sample:0.01') =>
    `[2026-12-22 20:33:02 UTC] [Loopress profile] ${reasons} rest POST /wp-json/loopress-api/v1/refresh-edd-cart ${ms}ms 26 queries status 200 mem 11.2MB | loopress boot x1 total 3.6ms self 3.6ms 0 queries`;

describe('sampled lines', () => {
    test('read their reasons and rate', () => {
        expect(parseProfileLine(SAMPLED(40, 'slow,sample:0.01'))).toMatchObject({ context: 'rest', slow: true, error: false, sampleRate: 0.01 });
    });

    test('give traffic per endpoint, and stay out of the slow tables unless slow', () => {
        const requests = [SAMPLED(40), SAMPLED(60), SAMPLED(900, 'slow,sample:0.01')].map((line) => parseProfileLine(line)!);

        expect(traffic(requests)).toEqual([
            { key: 'rest POST /wp-json/loopress-api/v1/refresh-edd-cart', sampled: 3, estimated: 300, medianMs: 60, queries: 26 },
        ]);
        expect(summarize(requests).byEndpoint).toHaveLength(1);
        expect(summarize(requests).byEndpoint[0]?.count).toBe(1);
    });
});
