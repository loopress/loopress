import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiFetch } from '../api';
import type { Performance } from './types';

export function usePerformance(includeLoopress: boolean) {
    return useQuery<Performance>({
        queryKey: ['performance', includeLoopress],
        queryFn: () => apiFetch<Performance>(includeLoopress ? '/performance?loopress=1' : '/performance'),
        staleTime: 10_000,
        placeholderData: keepPreviousData,
    });
}
