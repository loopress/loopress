import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../api';
import type { DebugState } from '../performance/DebugMode';

export type LogsResponse = { sources: { id: string; path: string; size: number }[]; source: string | null; lines: string[]; profiling: boolean; debug: DebugState };

// The end of one log, the first readable one when source is null.
export function useLog(source: string | null) {
    return useQuery<LogsResponse>({
        queryKey: ['logs', source],
        queryFn: () => apiFetch<LogsResponse>(source ? `/logs?source=${encodeURIComponent(source)}` : '/logs'),
        staleTime: 10_000,
    });
}
