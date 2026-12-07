import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TabPanel } from '@wordpress/components';
import { TabErrorBoundary } from './ErrorBoundary';

let broken = true;

function Panel() {
    if (broken) throw new Error("Cannot read properties of undefined (reading 'length')");
    return <p>Panel content</p>;
}

function renderTabs(client: QueryClient) {
    return render(
        <QueryClientProvider client={client}>
            <TabPanel tabs={[{ name: 'code', title: 'Code' }, { name: 'config', title: 'Config' }]}>
                {(tab: { name: string }) => <TabErrorBoundary key={tab.name}><Panel /></TabErrorBoundary>}
            </TabPanel>
        </QueryClientProvider>,
    );
}

describe('TabErrorBoundary', () => {
    beforeEach(() => {
        broken = true;
        // React logs every caught render error: expected here.
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    test('replaces only the failing panel, the tabs stay', () => {
        renderTabs(new QueryClient());

        expect(screen.getByText(/This tab could not be displayed: Cannot read properties of undefined/)).toBeInTheDocument();
        expect(screen.getAllByRole('tab')).toHaveLength(2);
    });

    test('shows the text of a thrown value that is not an Error', () => {
        function Throws(): never {
            throw 'Render failed';
        }
        render(<QueryClientProvider client={new QueryClient()}><TabErrorBoundary><Throws /></TabErrorBoundary></QueryClientProvider>);

        expect(screen.getByText('This tab could not be displayed: Render failed')).toBeInTheDocument();
    });

    test('reloads the tab: drops the cached answers of the failed panel and renders it again', async () => {
        const client = new QueryClient();
        client.setQueryData(['hook-files'], { unexpected: true });
        renderTabs(client);

        broken = false;
        await userEvent.click(screen.getByRole('button', { name: 'Reload this tab' }));

        expect(await screen.findByText('Panel content')).toBeInTheDocument();
        expect(client.getQueryData(['hook-files'])).toBeUndefined();
    });
});
