import { createRoot } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from './api';
import { ErrorBoundary } from './ErrorBoundary';

// Last resort, around the whole page: a render error inside a tab is caught by that tab's own
// boundary (TabErrorBoundary), this one only sees the header and the banners failing.
function pageError(error: Error) {
    return (
        <div style={{ padding: '16px', color: '#d63638' }}>
            <strong>{__('Something went wrong.', 'loopress')}</strong>
            <pre style={{ marginTop: '8px', fontSize: '12px', whiteSpace: 'pre-wrap' }}>
                {error.message}
            </pre>
        </div>
    );
}

// Shared bootstrap for both edition entry points (full/index.tsx / light/index.tsx):
// the build ships exactly one of them per artifact, see scripts/build-flavor.cjs.
export function mount(app: React.ReactElement) {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: {
                // A 4xx (plugin not active, not found...) answers the same the second time.
                retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status !== undefined && error.status < 500),
                refetchOnWindowFocus: false,
            },
        },
    });

    const container = document.getElementById('loopress-admin-root');
    if (container) {
        createRoot(container).render(
            <ErrorBoundary fallback={pageError}>
                <QueryClientProvider client={queryClient}>{app}</QueryClientProvider>
            </ErrorBoundary>
        );
    }
}
