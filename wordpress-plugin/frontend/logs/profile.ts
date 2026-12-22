// Reads the `[Loopress profile]` lines Shared\Profiler writes (see its summary()), one per slow
// request, and sums them up per endpoint and per piece of the site's code.

export type ProfileEntry = { label: string; calls: number; selfMs: number; queries: number };
export type ProfiledRequest = { context: string; method: string; uri: string; ms: number; queries: number; dbMs: number | null; entries: ProfileEntry[] };

const REQUEST = /\[Loopress profile\] (.+?) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CLI) (\S*) ([\d.]+)ms (\d+) queries(?: db ([\d.]+)ms)?/;
const ENTRY = /^(.+?) x(\d+) total [\d.]+ms self ([\d.]+)ms (\d+) queries/;

export function parseProfileLine(line: string): ProfiledRequest | null {
    const match = REQUEST.exec(line);
    if (!match) return null;

    const entries = line.split(' | ').slice(1).flatMap((part) => {
        const entry = ENTRY.exec(part.trim());
        return entry ? [{ label: entry[1] ?? '', calls: Number(entry[2]), selfMs: Number(entry[3]), queries: Number(entry[4]) }] : [];
    });

    return {
        context: match[1] ?? '', method: match[2] ?? '', uri: match[3] ?? '', ms: Number(match[4]), queries: Number(match[5]),
        dbMs: match[6] === undefined ? null : Number(match[6]), entries,
    };
}

export type Total = { key: string; count: number; totalMs: number; maxMs: number; queries: number };

function add(totals: Map<string, Total>, key: string, ms: number, queries: number) {
    const total = totals.get(key) ?? { key, count: 0, totalMs: 0, maxMs: 0, queries: 0 };
    total.count += 1;
    total.totalMs += ms;
    total.maxMs = Math.max(total.maxMs, ms);
    total.queries += queries;
    totals.set(key, total);
}

// Costliest first: what to look at first, whether it is one slow call or many small ones.
export function summarize(requests: ProfiledRequest[]): { byEndpoint: Total[]; byCode: Total[] } {
    const byEndpoint = new Map<string, Total>();
    const byCode = new Map<string, Total>();
    for (const request of requests) {
        add(byEndpoint, `${request.context.split(' ')[0]} ${request.method} ${request.uri}`, request.ms, request.queries);
        for (const entry of request.entries) add(byCode, entry.label, entry.selfMs, entry.queries);
    }
    const sorted = (totals: Map<string, Total>) => [...totals.values()].sort((a, b) => b.totalMs - a.totalMs);
    return { byEndpoint: sorted(byEndpoint), byCode: sorted(byCode) };
}
