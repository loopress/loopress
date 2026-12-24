import { describe, expect, test } from 'vitest';
import { errorTotals, httpHosts, parseProfileLine, period, repeatedQueries, summarize, traffic } from './profile';

const line = (record: Record<string, unknown>) => JSON.stringify({
    time: '2026-12-22T20:33:02Z', reasons: ['slow'], kind: 'rest', method: 'GET', uri: '/wp-json/loopress-api/v1/catalog',
    ms: 60.1, queries: 118, status: 200, memoryMb: 11.2, http: { calls: 0, ms: 0 }, code: [], ...record,
});

const CATALOG = line({
    dbMs: 9.8,
    code: [
        { label: 'route Catalog::get', calls: 1, totalMs: 16.4, selfMs: 16.4, selfQueries: 93, interrupted: true },
        { label: 'loopress boot', calls: 1, totalMs: 3.6, selfMs: 3.6, selfQueries: 0 },
    ],
});
const AJAX = line({
    kind: 'ajax', action: 'heartbeat', method: 'POST', uri: '/wp-admin/admin-ajax.php', ms: 300, queries: 12, status: 500, memoryMb: 41.5,
    reasons: ['error', 'slow'], http: { calls: 2, ms: 250 }, code: [{ label: 'action cart.php::count', calls: 3, totalMs: 40, selfMs: 40, selfQueries: 6 }],
});
const SAMPLED = (ms: number, reasons = ['sample']) => line({ reasons, sampleRate: 0.01, method: 'POST', uri: '/wp-json/loopress-api/v1/refresh-edd-cart', ms, queries: 26 });

describe('parseProfileLine', () => {
    test('reads a request and each piece of code', () => {
        expect(parseProfileLine(CATALOG)).toEqual({
            sql: [], hosts: [], errors: [], time: Date.UTC(2026, 11, 22, 20, 33, 2), route: null, kind: 'rest', action: null, method: 'GET', uri: '/wp-json/loopress-api/v1/catalog', ms: 60.1, queries: 118, dbMs: 9.8,
            status: 200, memoryMb: 11.2, httpCalls: 0, httpMs: 0, slow: true, error: false, sampleRate: null,
            entries: [
                { label: 'route Catalog::get', calls: 1, selfMs: 16.4, queries: 93, interrupted: true },
                { label: 'loopress boot', calls: 1, selfMs: 3.6, queries: 0, interrupted: false },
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

        expect(byEndpoint[0]).toEqual({ key: 'ajax heartbeat', count: 1, totalMs: 300, maxMs: 300, queries: 12, slow: 1, failed: 1, interrupted: 0, maxMemoryMb: 41.5, httpCalls: 2, httpMs: 250 });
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
            { key: 'rest POST /wp-json/loopress-api/v1/refresh-edd-cart', sampled: 3, estimated: 300, medianMs: 60, queries: 26, estimatedQueries: 7800, queryShare: 1 },
        ]);
        expect(summarize(requests).byEndpoint).toHaveLength(1);
        expect(summarize(requests).byEndpoint[0]?.count).toBe(1);
    });

    test('weigh each line by its rate, which can change within a log', () => {
        const at = (sampleRate: number, ms: number, queries: number) => parseProfileLine(line({ reasons: ['sample'], sampleRate, ms, queries }))!;

        expect(traffic([at(0.01, 40, 1), at(1, 900, 100), at(1, 900, 100)])[0]).toMatchObject({ estimated: 102, estimatedQueries: 300, medianMs: 40, queries: 3 });
    });

    test('put the endpoint heaviest on the database first, not the slowest, grouped by route', () => {
        const item = (id: number) => line({ reasons: ['sample'], sampleRate: 0.1, uri: `/wp-json/shop/v1/items/${id}`, route: '/shop/v1/items/(?P<id>[^/]+)', ms: 20, queries: 30 });
        const report = line({ reasons: ['sample'], sampleRate: 0.1, uri: '/report', kind: 'page', ms: 4000, queries: 20 });
        const rows = traffic([report, item(12), item(13)].map((raw) => parseProfileLine(raw)!));

        expect(rows.map((row) => [row.key, row.estimatedQueries, row.queryShare])).toEqual([
            ['rest GET /shop/v1/items/(?P<id>[^/]+)', 600, 0.75],
            ['page GET /report', 200, 0.25],
        ]);
    });
});

test('period spans the first to the last request, whatever their order', () => {
    const at = (time: string) => parseProfileLine(line({ time }))!;

    expect(period([at('2026-12-22T20:10:00Z'), at('2026-12-22T20:00:00Z')])).toEqual({ from: Date.UTC(2026, 11, 22, 20, 0), to: Date.UTC(2026, 11, 22, 20, 10) });
    expect(period([])).toBeNull();
});

test('repeated queries add up per endpoint, timed ones first', () => {
    const sql = (rows: unknown[]) => parseProfileLine(line({ sql: rows }))!;
    const rows = repeatedQueries([
        sql([{ query: 'SELECT a WHERE id = ?', count: 90 }]),
        sql([{ query: 'SELECT a WHERE id = ?', count: 96 }, { query: 'SELECT b', count: 1, ms: 12, caller: 'Catalog->get > get_posts' }]),
    ]);

    expect(rows.map(({ query, requests, count, timed, ms, caller }) => ({ query, requests, count, timed, ms, caller }))).toEqual([
        { query: 'SELECT b', requests: 1, count: 1, timed: 1, ms: 12, caller: 'Catalog->get > get_posts' },
        { query: 'SELECT a WHERE id = ?', requests: 2, count: 186, timed: 0, ms: 0, caller: null },
    ]);
});

test('outgoing calls add up per host, slowest first', () => {
    const request = (hosts: unknown[]) => parseProfileLine(line({ http: { calls: 1, ms: 1, hosts } }))!;

    expect(httpHosts([request([{ host: 'a.test', calls: 1, ms: 10 }]), request([{ host: 'b.test', calls: 1, ms: 50 }, { host: 'a.test', calls: 2, ms: 20 }])])).toEqual([
        { host: 'b.test', calls: 1, ms: 50 },
        { host: 'a.test', calls: 3, ms: 30 },
    ]);
});

describe('errorTotals', () => {
    const THROWN = { type: 'TypeError', file: 'api/catalog.php', line: 42, label: 'route Catalog::get', count: 1 };
    const at = (time: string, errors: unknown) => parseProfileLine(line({ time, reasons: ['exception'], errors }))!;

    test('adds the same error up, most recent first', () => {
        const rows = errorTotals([
            at('2026-12-22T20:00:00Z', [THROWN, { type: 'LogicException', file: 'plugin woocommerce', count: 2 }]),
            at('2026-12-22T21:00:00Z', [{ ...THROWN, count: 3 }]),
            at('2026-12-22T20:30:00Z', 'nonsense'),
        ]);

        expect(rows).toMatchObject([
            { ...THROWN, count: 4, last: Date.UTC(2026, 11, 22, 21) },
            { type: 'LogicException', file: 'plugin woocommerce', line: null, label: null, count: 2 },
        ]);
    });

    test('a request logged only for its error is neither slow nor failed', () => {
        expect(summarize([at('2026-12-22T20:00:00Z', [THROWN])]).byEndpoint).toEqual([]);
    });
});
