import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DiagnosticsBanner } from './DiagnosticsBanner';
import type { Diagnostics } from '../types';

function wrapperWithData(data: Diagnostics) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['diagnostics'], data);
    return function Wrapper({ children }: { children: React.ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
}

function loadingWrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('DiagnosticsBanner', () => {
    test('renders nothing while loading', () => {
        const { container } = render(<DiagnosticsBanner />, { wrapper: loadingWrapper });
        expect(container).toBeEmptyDOMElement();
    });

    test('renders nothing when there are no issues', () => {
        const data: Diagnostics = {
            php_version: '8.2.0',
            platform_php: '8.2.0',
            issues: [],
        };
        const { container } = render(<DiagnosticsBanner />, { wrapper: wrapperWithData(data) });
        expect(container).toBeEmptyDOMElement();
    });

    test('renders a warning for a pin above the server', () => {
        const data: Diagnostics = {
            php_version: '8.2.29',
            platform_php: '8.3.0',
            issues: [
                {
                    code: 'platform_php_above_server',
                    message: 'config.platform.php is 8.3.0, above the server.',
                },
            ],
        };

        render(<DiagnosticsBanner />, { wrapper: wrapperWithData(data) });
        expect(screen.getByText(/Platform issue detected/i)).toBeInTheDocument();
        expect(screen.getByText(/config\.platform\.php is 8\.3\.0/i)).toBeInTheDocument();
        expect(screen.getByText(/Running PHP 8\.2\.29/i)).toBeInTheDocument();
        expect(screen.getByText(/composer\.json declares 8\.3\.0/i)).toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    test('renders a non-platform issue without a PHP version line', () => {
        const data: Diagnostics = {
            php_version: '8.2.29',
            platform_php: '8.2.29',
            issues: [
                {
                    code: 'vendor_publicly_accessible',
                    message: 'vendor/ is reachable over HTTP.',
                },
            ],
        };

        render(<DiagnosticsBanner />, { wrapper: wrapperWithData(data) });
        expect(screen.getByText(/Diagnostics issue detected/i)).toBeInTheDocument();
        expect(screen.getByText(/vendor\/ is reachable over HTTP/i)).toBeInTheDocument();
        expect(screen.queryByText(/Running PHP/i)).not.toBeInTheDocument();
    });
});
