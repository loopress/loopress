// Reads the JSON Lines Shared\Profiler::record() writes, one object per slow, failed or sampled
// request. Slow and failed ones are summed up per endpoint and per piece of the site's code;
// sampled ones, a fair slice of all the traffic, give its volume and median time.

export type ProfileEntry = { label: string; calls: number; selfMs: number; queries: number };
export type ProfiledRequest = {
    kind: string; action: string | null; method: string; uri: string; ms: number; queries: number; dbMs: number | null;
    status: number | null; memoryMb: number | null; httpCalls: number; httpMs: number; entries: ProfileEntry[];
    slow: boolean; error: boolean; sampleRate: number | null;
};

type RawRecord = {
    reasons?: unknown; kind?: unknown; action?: unknown; method?: unknown; uri?: unknown; ms?: unknown; queries?: unknown;
    dbMs?: unknown; status?: unknown; memoryMb?: unknown; sampleRate?: unknown; http?: { calls?: unknown; ms?: unknown }; code?: unknown;
};

const num = (value: unknown): number | null => (typeof value === 'number' ? value : null);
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
    const code = Array.isArray(raw.code) ? (raw.code as Record<string, unknown>[]) : [];

    return {
        kind: str(raw.kind) ?? '?', action: str(raw.action), method: str(raw.method) ?? '?', uri: str(raw.uri) ?? '',
        ms, queries: num(raw.queries) ?? 0, dbMs: num(raw.dbMs), status: num(raw.status), memoryMb: num(raw.memoryMb),
        httpCalls: num(raw.http?.calls) ?? 0, httpMs: num(raw.http?.ms) ?? 0,
        entries: code.map((entry) => ({ label: str(entry.label) ?? '?', calls: num(entry.calls) ?? 0, selfMs: num(entry.selfMs) ?? 0, queries: num(entry.queries) ?? 0 })),
        slow: reasons.includes('slow'), error: reasons.includes('error'), sampleRate: reasons.includes('sample') ? num(raw.sampleRate) : null,
    };
}

// slow and failed: how many of the requests behind a row were logged for being slow, for failing
// (status 500 or more), or both. memory, httpCalls and httpMs only add up per endpoint: a piece of
// code has none of its own.
export type Total = {
    key: string; count: number; totalMs: number; maxMs: number; queries: number; slow: number; failed: number;
    maxMemoryMb: number; httpCalls: number; httpMs: number;
};

function add(totals: Map<string, Total>, key: string, ms: number, queries: number, request: ProfiledRequest, wholeRequest: boolean) {
    const total = totals.get(key) ?? { key, count: 0, totalMs: 0, maxMs: 0, queries: 0, slow: 0, failed: 0, maxMemoryMb: 0, httpCalls: 0, httpMs: 0 };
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
}

// Costliest first: what to look at first, whether it is one slow call or many small ones.
// admin-ajax.php serves every ajax action of every plugin from one URL: its action tells them apart.
function endpoint(request: ProfiledRequest): string {
    return request.kind === 'ajax' ? `ajax ${request.action ?? '?'}` : `${request.kind} ${request.method} ${request.uri}`;
}

export function summarize(requests: ProfiledRequest[]): { byEndpoint: Total[]; byCode: Total[] } {
    const byEndpoint = new Map<string, Total>();
    const byCode = new Map<string, Total>();
    for (const request of requests.filter((candidate) => candidate.slow || candidate.error)) {
        add(byEndpoint, endpoint(request), request.ms, request.queries, request, true);
        for (const entry of request.entries) add(byCode, entry.label, entry.selfMs, entry.queries, request, false);
    }
    const sorted = (totals: Map<string, Total>) => [...totals.values()].sort((a, b) => b.totalMs - a.totalMs);
    return { byEndpoint: sorted(byEndpoint), byCode: sorted(byCode) };
}

export type Traffic = { key: string; sampled: number; estimated: number; medianMs: number; queries: number };

// Each sampled line stands for 1 / rate requests. Busiest first.
export function traffic(requests: ProfiledRequest[]): Traffic[] {
    const groups = new Map<string, ProfiledRequest[]>();
    for (const request of requests) {
        if (request.sampleRate === null) continue;
        groups.set(endpoint(request), [...(groups.get(endpoint(request)) ?? []), request]);
    }

    return [...groups.entries()].map(([key, sampled]) => {
        const times = sampled.map((request) => request.ms).sort((a, b) => a - b);
        return {
            key,
            sampled: sampled.length,
            estimated: Math.round(sampled.reduce((sum, request) => sum + 1 / (request.sampleRate ?? 1), 0)),
            medianMs: times[Math.floor(times.length / 2)] ?? 0,
            queries: Math.round(sampled.reduce((sum, request) => sum + request.queries, 0) / sampled.length),
        };
    }).sort((a, b) => b.estimated - a.estimated);
}
