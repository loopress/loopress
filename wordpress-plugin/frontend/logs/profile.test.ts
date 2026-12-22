import { describe, expect, test } from 'vitest';
import { parseProfileLine, summarize, traffic } from './profile';

const line = (record: Record<string, unknown>) => JSON.stringify({
    time: '2026-12-22T20:33:02Z', reasons: ['slow'], kind: 'rest', method: 'GET', uri: '/wp-json/loopress-api/v1/catalog',
    ms: 60.1, queries: 118, status: 200, memoryMb: 11.2, http: { calls: 0, ms: 0 }, code: [], ...record,
});

const CATALOG = line({
    dbMs: 9.8,
    code: [
        { label: 'route Catalog::get', calls: 1, totalMs: 16.4, selfMs: 16.4, queries: 93 },
        { label: 'loopress boot', calls: 1, totalMs: 3.6, selfMs: 3.6, queries: 0 },
    ],
});
const AJAX = line({
    kind: 'ajax', action: 'heartbeat', method: 'POST', uri: '/wp-admin/admin-ajax.php', ms: 300, queries: 12, status: 500, memoryMb: 41.5,
    reasons: ['error', 'slow'], http: { calls: 2, ms: 250 }, code: [{ label: 'action cart.php::count', calls: 3, totalMs: 40, selfMs: 40, queries: 6 }],
});
const SAMPLED = (ms: number, reasons = ['sample']) => line({ reasons, sampleRate: 0.01, method: 'POST', uri: '/wp-json/loopress-api/v1/refresh-edd-cart', ms, queries: 26 });

describe('parseProfileLine', () => {
    test('reads a request and each piece of code', () => {
        expect(parseProfileLine(CATALOG)).toEqual({
            kind: 'rest', action: null, method: 'GET', uri: '/wp-json/loopress-api/v1/catalog', ms: 60.1, queries: 118, dbMs: 9.8,
            status: 200, memoryMb: 11.2, httpCalls: 0, httpMs: 0, slow: true, error: false, sampleRate: null,
            entries: [
                { label: 'route Catalog::get', calls: 1, selfMs: 16.4, queries: 93 },
                { label: 'loopress boot', calls: 1, selfMs: 3.6, queries: 0 },
            ],
        });
    });

    test('reads the ajax action, the reasons and the outgoing calls', () => {
        expect(parseProfileLine(AJAX)).toMatchObject({ kind: 'ajax', action: 'heartbeat', error: true, slow: true, dbMs: null, httpCalls: 2, httpMs: 250 });
    });

    test('skips the file guard and broken lines', () => {
        expect(parseProfileLine('<?php exit; ?>')).toBeNull();
        expect(parseProfileLine('{"time":"2026-12-22T20:3')).toBeNull();
        expect(parseProfileLine('{"time":"2026-12-22T20:33:02Z"}')).toBeNull();
    });
});

describe('summarize', () => {
    test('sums per endpoint and per piece of code, costliest first, ajax by action', () => {
        const { byEndpoint, byCode } = summarize([CATALOG, CATALOG, AJAX].map((raw) => parseProfileLine(raw)!));

        expect(byEndpoint[0]).toEqual({ key: 'ajax heartbeat', count: 1, totalMs: 300, maxMs: 300, queries: 12, slow: 1, failed: 1, maxMemoryMb: 41.5, httpCalls: 2, httpMs: 250 });
        expect(byCode[0]).toMatchObject({ key: 'action cart.php::count', slow: 1, failed: 1, httpCalls: 0 });
        expect(byEndpoint[1]).toMatchObject({ key: 'rest GET /wp-json/loopress-api/v1/catalog', count: 2, queries: 236 });
        expect(byCode.map((total) => total.key)).toEqual(['action cart.php::count', 'route Catalog::get', 'loopress boot']);
    });
});

describe('sampled lines', () => {
    test('read their rate', () => {
        expect(parseProfileLine(SAMPLED(40, ['slow', 'sample']))).toMatchObject({ slow: true, error: false, sampleRate: 0.01 });
    });

    test('give traffic per endpoint, and stay out of the slow tables unless slow', () => {
        const requests = [SAMPLED(40), SAMPLED(60), SAMPLED(900, ['slow', 'sample'])].map((raw) => parseProfileLine(raw)!);

        expect(traffic(requests)).toEqual([
            { key: 'rest POST /wp-json/loopress-api/v1/refresh-edd-cart', sampled: 3, estimated: 300, medianMs: 60, queries: 26 },
        ]);
        expect(summarize(requests).byEndpoint).toHaveLength(1);
        expect(summarize(requests).byEndpoint[0]?.count).toBe(1);
    });
});
