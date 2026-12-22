// Reads the `[Loopress profile]` lines Shared\Profiler writes (see its summary()): one per slow,
// failed or sampled request. Slow and failed ones are summed up per endpoint and per piece of the
// site's code; sampled ones, a fair slice of all the traffic, give its volume and median time.

export type ProfileEntry = { label: string; calls: number; selfMs: number; queries: number };
export type ProfiledRequest = {
    context: string; method: string; uri: string; ms: number; queries: number; dbMs: number | null;
    status: number | null; memoryMb: number | null; httpCalls: number; httpMs: number; entries: ProfileEntry[];
    slow: boolean; error: boolean; sampleRate: number | null;
};

// Why the line was written (Profiler::reasons()), right after the tag. Lines written before it
// existed carry none, and were all slow ones.
const REASONS = /\[Loopress profile\] ((?:slow|error|sample:[\d.]+)(?:,(?:slow|error|sample:[\d.]+))*) /;

const REQUEST = /\[Loopress profile\] (.+?) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CLI) (\S*) ([\d.]+)ms (\d+) queries/;
// Request-wide fields after the query count, each optional (SQL time needs SAVEQUERIES, older lines lack the rest).
const DB = / db ([\d.]+)ms/;
const STATUS = / status (\d+)/;
const MEMORY = / mem ([\d.]+)MB/;
const HTTP = / http (\d+) ([\d.]+)ms/;
const ENTRY = /^(.+?) x(\d+) total [\d.]+ms self ([\d.]+)ms (\d+) queries/;

export function parseProfileLine(raw: string): ProfiledRequest | null {
    const reasons = REASONS.exec(raw)?.[1]?.split(',') ?? ['slow'];
    const line = raw.replace(REASONS, '[Loopress profile] ');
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
        slow: reasons.includes('slow'), error: reasons.includes('error'),
        sampleRate: Number(reasons.find((reason) => reason.startsWith('sample:'))?.slice(7)) || null,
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
// admin-ajax.php serves every ajax action of every plugin from one URL: its action (the context's
// second word, `ajax heartbeat`) is what tells them apart.
function endpoint(request: ProfiledRequest): string {
    const [kind = '', action] = request.context.split(' ');
    return kind === 'ajax' ? `ajax ${action ?? '?'}` : `${kind} ${request.method} ${request.uri}`;
}

export function summarize(requests: ProfiledRequest[]): { byEndpoint: Total[]; byCode: Total[] } {
    const byEndpoint = new Map<string, Total>();
    const byCode = new Map<string, Total>();
    for (const request of requests.filter((candidate) => candidate.slow || candidate.error)) {
        add(byEndpoint, endpoint(request), request.ms, request.queries, request);
        for (const entry of request.entries) add(byCode, entry.label, entry.selfMs, entry.queries);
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
