// Reads the `[Loopress profile]` lines Shared\Profiler writes (see its summary()), one per slow
// request, and sums them up per endpoint and per piece of the site's code.

export type ProfileEntry = { label: string; calls: number; selfMs: number; queries: number };
export type ProfiledRequest = {
    context: string; method: string; uri: string; ms: number; queries: number; dbMs: number | null;
    status: number | null; memoryMb: number | null; httpCalls: number; httpMs: number; entries: ProfileEntry[];
};

const REQUEST = /\[Loopress profile\] (.+?) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CLI) (\S*) ([\d.]+)ms (\d+) queries/;
// Request-wide fields after the query count, each optional (SQL time needs SAVEQUERIES, older lines lack the rest).
const DB = / db ([\d.]+)ms/;
const STATUS = / status (\d+)/;
const MEMORY = / mem ([\d.]+)MB/;
const HTTP = / http (\d+) ([\d.]+)ms/;
const ENTRY = /^(.+?) x(\d+) total [\d.]+ms self ([\d.]+)ms (\d+) queries/;

export function parseProfileLine(line: string): ProfiledRequest | null {
    const match = REQUEST.exec(line);
    if (!match) return null;

    const [head = '', ...parts] = line.split(' | ');
    const field = (pattern: RegExp, group = 1) => {
        const value = pattern.exec(head)?.[group];
        return value === undefined ? null : Number(value);
    };

    const entries = parts.flatMap((part) => {
        const entry = ENTRY.exec(part.trim());
        return entry ? [{ label: entry[1] ?? '', calls: Number(entry[2]), selfMs: Number(entry[3]), queries: Number(entry[4]) }] : [];
    });

    return {
        context: match[1] ?? '', method: match[2] ?? '', uri: match[3] ?? '', ms: Number(match[4]), queries: Number(match[5]),
        dbMs: field(DB), status: field(STATUS), memoryMb: field(MEMORY),
        httpCalls: field(HTTP) ?? 0, httpMs: field(HTTP, 2) ?? 0, entries,
    };
}

// memory, httpCalls, httpMs and errors only add up per endpoint: a piece of code has none of its own.
export type Total = { key: string; count: number; totalMs: number; maxMs: number; queries: number; maxMemoryMb: number; httpCalls: number; httpMs: number; errors: number };

function add(totals: Map<string, Total>, key: string, ms: number, queries: number, request?: ProfiledRequest) {
    const total = totals.get(key) ?? { key, count: 0, totalMs: 0, maxMs: 0, queries: 0, maxMemoryMb: 0, httpCalls: 0, httpMs: 0, errors: 0 };
    total.count += 1;
    total.totalMs += ms;
    total.maxMs = Math.max(total.maxMs, ms);
    total.queries += queries;
    if (request) {
        total.maxMemoryMb = Math.max(total.maxMemoryMb, request.memoryMb ?? 0);
        total.httpCalls += request.httpCalls;
        total.httpMs += request.httpMs;
        if ((request.status ?? 0) >= 500) total.errors += 1;
    }
    totals.set(key, total);
}

// Costliest first: what to look at first, whether it is one slow call or many small ones.
export function summarize(requests: ProfiledRequest[]): { byEndpoint: Total[]; byCode: Total[] } {
    const byEndpoint = new Map<string, Total>();
    const byCode = new Map<string, Total>();
    for (const request of requests) {
        add(byEndpoint, `${request.context.split(' ')[0]} ${request.method} ${request.uri}`, request.ms, request.queries, request);
        for (const entry of request.entries) add(byCode, entry.label, entry.selfMs, entry.queries);
    }
    const sorted = (totals: Map<string, Total>) => [...totals.values()].sort((a, b) => b.totalMs - a.totalMs);
    return { byEndpoint: sorted(byEndpoint), byCode: sorted(byCode) };
}
