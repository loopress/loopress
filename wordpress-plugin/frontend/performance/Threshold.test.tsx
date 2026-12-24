import { expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Threshold } from './Threshold';

function show(data: { threshold: number | 'off'; locked: boolean }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['profile-threshold'], data);
    render(<QueryClientProvider client={client}><Threshold /></QueryClientProvider>);
    return screen.getByRole('combobox', { name: 'Log requests slower than' }) as HTMLSelectElement;
}

test('500 ms can be changed', () => {
    const field = show({ threshold: 500, locked: false });

    expect(field.value).toBe('500');
    expect(field.disabled).toBe(false);
    expect(screen.queryByText(/^Set in wp-config\.php/)).toBeNull();
});

test('is locked, with its value, when LOOPRESS_PROFILE is defined', () => {
    const field = show({ threshold: 200, locked: true });

    expect(field.disabled).toBe(true);
    expect(field.selectedOptions[0]?.textContent).toBe('200 ms');
    expect(screen.getByText(/^Set in wp-config\.php/)).toBeTruthy();
});
