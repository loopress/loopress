import { Component } from '@wordpress/element';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@wordpress/components';

interface ErrorBoundaryProps {
    // Renders the caught error, with `reset` to render the children again.
    fallback: (error: Error, reset: () => void) => React.ReactNode;
    children: React.ReactNode;
}

interface ErrorBoundaryState {
    error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    state: ErrorBoundaryState = { error: null };

    static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
        return { error: error instanceof Error ? error : new Error(String(error)) };
    }

    reset = () => this.setState({ error: null });

    render() {
        return this.state.error ? this.props.fallback(this.state.error, this.reset) : this.props.children;
    }
}

function TabFallback({ error, reset }: Readonly<{ error: Error; reset: () => void }>) {
    const queryClient = useQueryClient();

    // While the fallback shows, the failed panel is unmounted, so its queries are the inactive
    // ones (with the other tabs' queries, which refetch anyway when their tab opens). Resetting
    // them drops the cached bad answer before the panel mounts again and fetches it anew.
    const reload = () => {
        void queryClient.resetQueries({ type: 'inactive' }).then(reset);
    };

    return (
        <Notice status="error" isDismissible={false}>
            <p style={{ margin: 0 }}>This tab could not be displayed: {error.message}</p>
            <Button variant="secondary" size="small" style={{ marginTop: 8 }} onClick={reload}>
                Reload this tab
            </Button>
        </Notice>
    );
}

const tabFallback = (error: Error, reset: () => void) => <TabFallback error={error} reset={reset} />;

// Wraps one tab panel: a render error (an endpoint answering an unexpected shape...) replaces
// that panel only, the header and the tabs stay usable.
export function TabErrorBoundary({ children }: Readonly<{ children: React.ReactNode }>) {
    return <ErrorBoundary fallback={tabFallback}>{children}</ErrorBoundary>;
}
