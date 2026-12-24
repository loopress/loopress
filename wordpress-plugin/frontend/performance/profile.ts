// Reads the JSON Lines Logs\RequestLog::record() writes, one object per slow, failed or sampled
// request, or one where the site's code threw. Slow and failed ones are summed up per endpoint and per piece of the site's code;
// sampled ones, a fair slice of all the traffic, give its volume and median time.

export type ProfileEntry = { label: string; calls: number; selfMs: number; queries: number; interrupted: boolean };
export type ProfiledQuery = { query: string; count: number; ms: number | null; caller: string | null };
export type ProfiledHost = { host: string; calls: number; ms: number };
// file: relative to wp-content/loopress/, or only whose code it is (`plugin woocommerce`), then with no line.
export type ProfiledError = { type: string; file: string; line: number | null; label: string | null; count: number };
export type ProfiledRequest = {
    sql: ProfiledQuery[]; hosts: ProfiledHost[]; errors: ProfiledError[];
    time: number | null; route: string | null;
    kind: string; action: string | null; method: string; uri: string; ms: number; queries: number; dbMs: number | null;
    status: number | null; memoryMb: number | null; httpCalls: number; httpMs: number; entries: ProfileEntry[];
    slow: boolean; error: boolean; sampleRate: number | null;
};

type RawRecord = {
    time?: unknown; route?: unknown;
    reasons?: unknown; kind?: unknown; action?: unknown; method?: unknown; uri?: unknown; ms?: unknown; queries?: unknown;
    dbMs?: unknown; status?: unknown; memoryMb?: unknown; sampleRate?: unknown; sql?: unknown; http?: { calls?: unknown; ms?: unknown; hosts?: unknown }; code?: unknown; errors?: unknown;
};

const num = (value: unknown): number | null => (typeof value === 'number' ? value : null);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value as Record<string, unknown>[] : []);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

// Anything else in the file (the `<?php exit; ?>` guard, a line cut by a rotation) is skipped.
export function parseProfileLine(line: string): ProfiledRequest | null {
    let raw: RawRecord;
    try {
        raw = JSON.parse(line) as RawRecord;
    } catch {
        return null;
    }
    const ms = num(raw?.ms);
    if (raw === null || typeof raw !== 'object' || ms === null) return null;

    const reasons = Array.isArray(raw.reasons) ? raw.reasons : [];

    const time = Date.parse(str(raw.time) ?? '');

    return {
        sql: list(raw.sql).map((row) => ({ query: str(row.query) ?? '?', count: num(row.count) ?? 0, ms: num(row.ms), caller: str(row.caller) })),
        hosts: list(raw.http?.hosts).map((row) => ({ host: str(row.host) ?? '?', calls: num(row.calls) ?? 0, ms: num(row.ms) ?? 0 })),
        errors: list(raw.errors).map((row) => ({ type: str(row.type) ?? '?', file: str(row.file) ?? '?', line: num(row.line), label: str(row.label), count: num(row.count) ?? 1 })),
        time: Number.isNaN(time) ? null : time, route: str(raw.route),
        kind: str(raw.kind) ?? '?', action: str(raw.action), method: str(raw.method) ?? '?', uri: str(raw.uri) ?? '',
        ms, queries: num(raw.queries) ?? 0, dbMs: num(raw.dbMs), status: num(raw.status), memoryMb: num(raw.memoryMb),
        httpCalls: num(raw.http?.calls) ?? 0, httpMs: num(raw.http?.ms) ?? 0,
        entries: list(raw.code).map((entry) => ({ label: str(entry.label) ?? '?', calls: num(entry.calls) ?? 0, selfMs: num(entry.selfMs) ?? 0, queries: num(entry.selfQueries) ?? 0, interrupted: entry.interrupted === true })),
        slow: reasons.includes('slow'), error: reasons.includes('error'), sampleRate: reasons.includes('sample') ? num(raw.sampleRate) : null,
    };
}

// slow and failed: how many of the requests behind a row were logged for being slow, for failing
// (status 500 or more), or both. interrupted: how many times the code never returned (exit,
// timeout, fatal error), code rows only. memory, httpCalls and httpMs only add up per endpoint: a piece of
// code has none of its own.
export type Total = {
    key: string; count: number; totalMs: number; maxMs: number; queries: number; slow: number; failed: number; interrupted: number;
    maxMemoryMb: number; httpCalls: number; httpMs: number;
};

function add(totals: Map<string, Total>, key: string, ms: number, queries: number, request: ProfiledRequest, wholeRequest: boolean) {
    const total = totals.get(key) ?? { key, count: 0, totalMs: 0, maxMs: 0, queries: 0, slow: 0, failed: 0, interrupted: 0, maxMemoryMb: 0, httpCalls: 0, httpMs: 0 };
    total.count += 1;
    total.totalMs += ms;
    total.maxMs = Math.max(total.maxMs, ms);
    total.queries += queries;
    if (request.slow) total.slow += 1;
    if (request.error) total.failed += 1;
    if (wholeRequest) {
        total.maxMemoryMb = Math.max(total.maxMemoryMb, request.memoryMb ?? 0);
        total.httpCalls += request.httpCalls;
        total.httpMs += request.httpMs;
    }
    totals.set(key, total);
    return total;
}

// Costliest first: what to look at first, whether it is one slow call or many small ones.
// A REST request goes by its registered route, so /items/12 and /items/13 are one row.
// admin-ajax.php serves every ajax action of every plugin from one URL: its action tells them apart.
function endpoint(request: ProfiledRequest): string {
    return request.kind === 'ajax' ? `ajax ${request.action ?? '?'}` : `${request.kind} ${request.method} ${request.route ?? request.uri}`;
}

export function summarize(requests: ProfiledRequest[]): { byEndpoint: Total[]; byCode: Total[] } {
    const byEndpoint = new Map<string, Total>();
    const byCode = new Map<string, Total>();
    for (const request of requests.filter(isSlowOrFailed)) {
        add(byEndpoint, endpoint(request), request.ms, request.queries, request, true);
        for (const entry of request.entries) {
            const total = add(byCode, entry.label, entry.selfMs, entry.queries, request, false);
            if (entry.interrupted) total.interrupted += 1;
        }
    }
    const sorted = (totals: Map<string, Total>) => [...totals.values()].sort((a, b) => b.totalMs - a.totalMs);
    return { byEndpoint: sorted(byEndpoint), byCode: sorted(byCode) };
}

// A query shape on one endpoint. ms and caller only come from requests logged in debug mode, timed
// counts the runs behind ms.
export type QueryTotal = { key: string; endpoint: string; query: string; requests: number; count: number; timed: number; ms: number; caller: string | null };

// The most time first, then the most repeated: without debug mode every time is 0.
export function repeatedQueries(requests: ProfiledRequest[]): QueryTotal[] {
    const totals = new Map<string, QueryTotal>();
    for (const request of requests) {
        for (const row of request.sql) {
            const key = `${endpoint(request)}\n${row.query}`;
            const total = totals.get(key) ?? { key, endpoint: endpoint(request), query: row.query, requests: 0, count: 0, timed: 0, ms: 0, caller: null };
            total.requests += 1;
            total.count += row.count;
            if (row.ms !== null) {
                total.timed += row.count;
                total.ms += row.ms;
            }
            total.caller ??= row.caller;
            totals.set(key, total);
        }
    }
    return [...totals.values()].sort((a, b) => b.ms - a.ms || b.count - a.count);
}

export function httpHosts(requests: ProfiledRequest[]): ProfiledHost[] {
    const totals = new Map<string, ProfiledHost>();
    for (const row of requests.flatMap((request) => request.hosts)) {
        const total = totals.get(row.host) ?? { host: row.host, calls: 0, ms: 0 };
        totals.set(row.host, { host: row.host, calls: total.calls + row.calls, ms: total.ms + row.ms });
    }
    return [...totals.values()].sort((a, b) => b.ms - a.ms);
}

export type ErrorTotal = ProfiledError & { key: string; last: number | null };

// The same error in the same code is one row, most recent first. The counts are a minimum: a
// request logged only for its error gets one line a minute per file.
export function errorTotals(requests: ProfiledRequest[]): ErrorTotal[] {
    const totals = new Map<string, ErrorTotal>();
    for (const request of requests) {
        for (const row of request.errors) {
            const key = [row.type, row.file, row.line, row.label].join('\n');
            const total = totals.get(key) ?? { ...row, key, count: 0, last: null };
            total.count += row.count;
            if (request.time !== null) total.last = Math.max(total.last ?? 0, request.time);
            totals.set(key, total);
        }
    }
    return [...totals.values()].sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
}

// Logged as slow or failed, not only for an error or for the sample.
export const isSlowOrFailed = (request: ProfiledRequest) => request.slow || request.error;

export type Traffic = { key: string; sampled: number; estimated: number; medianMs: number; queries: number; estimatedQueries: number; queryShare: number };

// First and last request of a set, what its counts are counted over.
export function period(requests: ProfiledRequest[]): { from: number; to: number } | null {
    const times = requests.flatMap((request) => request.time ?? []);
    times.sort((a, b) => a - b);
    const from = times[0];
    const to = times[times.length - 1];
    return from === undefined || to === undefined ? null : { from, to };
}

// Each sampled line stands for 1 / rate requests. The rate can change between two lines of a log.
const weight = (request: ProfiledRequest) => 1 / (request.sampleRate ?? 1);

function weightedMedianMs(sampled: ProfiledRequest[], totalWeight: number): number {
    let seen = 0;
    for (const request of [...sampled].sort((a, b) => a.ms - b.ms)) {
        seen += weight(request);
        if (seen > totalWeight / 2) return request.ms;
    }
    return 0;
}

// Heaviest on the database first: a cheap endpoint
// called all the time can cost it more than a slow one nobody opens.
export function traffic(requests: ProfiledRequest[]): Traffic[] {
    const groups = new Map<string, ProfiledRequest[]>();
    for (const request of requests) {
        if (request.sampleRate === null) continue;
        groups.set(endpoint(request), [...(groups.get(endpoint(request)) ?? []), request]);
    }

    const rows = [...groups.entries()].map(([key, sampled]) => {
        const estimated = sampled.reduce((sum, request) => sum + weight(request), 0);
        const estimatedQueries = sampled.reduce((sum, request) => sum + request.queries * weight(request), 0);
        return {
            key,
            sampled: sampled.length,
            estimated: Math.round(estimated),
            medianMs: weightedMedianMs(sampled, estimated),
            queries: Math.round(estimatedQueries / estimated),
            estimatedQueries: Math.round(estimatedQueries),
        };
    });
    const allQueries = rows.reduce((sum, row) => sum + row.estimatedQueries, 0);

    return rows
        .map((row) => ({ ...row, queryShare: allQueries > 0 ? row.estimatedQueries / allQueries : 0 }))
        .sort((a, b) => b.estimatedQueries - a.estimatedQueries || b.estimated - a.estimated);
}
