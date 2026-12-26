// The sums GET loopress/v1/performance answers with (Logs\ProfileSums), at most 50 rows per table.
import type { DebugState } from './DebugMode';

// slow and failed: how many of the requests behind a row were logged for being slow, for failing
// (status 500 or more), or both. interrupted: how many times the code never returned (exit,
// timeout, fatal error), code rows only. memory, httpCalls and httpMs only add up per endpoint: a
// piece of code has none of its own.
export type Total = {
    key: string; count: number; totalMs: number; maxMs: number; queries: number; slow: number; failed: number; interrupted: number;
    maxMemoryMb: number; httpCalls: number; httpMs: number;
};
export type Traffic = { key: string; sampled: number; estimated: number; medianMs: number; queries: number; estimatedQueries: number; queryShare: number };
// A query shape on one endpoint. ms and caller only come from requests logged in debug mode, timed
// counts the runs behind ms.
export type QueryTotal = { key: string; endpoint: string; query: string; requests: number; count: number; timed: number; ms: number; caller: string | null };
export type ProfiledHost = { host: string; calls: number; ms: number };
// file: relative to wp-content/loopress/, or only whose code it is (`plugin woocommerce`), then with no line.
export type ErrorTotal = { key: string; type: string; file: string; line: number | null; label: string | null; count: number; last: number | null };

type Period = { from: number; to: number } | null;

export type Performance = {
    profiling: boolean;
    debug: DebugState;
    // How many Loopress requests were left out.
    hidden: number;
    periods: { slow: Period; sampled: Period };
    endpoints: Total[];
    code: Total[];
    traffic: Traffic[];
    queries: QueryTotal[];
    hosts: ProfiledHost[];
    errors: ErrorTotal[];
};
