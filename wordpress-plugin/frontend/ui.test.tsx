import { afterEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CopyButton, ResourceSection, SourceDrawer, Table } from './ui';

describe('CopyButton', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('says the copy failed when the clipboard rejects', async () => {
        const user = userEvent.setup();
        vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });

        render(<CopyButton text="https://example.test" />);
        await user.click(screen.getByRole('button'));

        expect(await screen.findByText('Copy failed')).toBeInTheDocument();
    });

    test('says the copy failed when there is no clipboard (plain HTTP)', async () => {
        const user = userEvent.setup();
        vi.stubGlobal('navigator', {});

        render(<CopyButton text="https://example.test" />);
        await user.click(screen.getByRole('button'));

        expect(screen.getByText('Copy failed')).toBeInTheDocument();
    });

    test('confirms a successful copy', async () => {
        const user = userEvent.setup();
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });

        render(<CopyButton text="https://example.test" />);
        await user.click(screen.getByRole('button'));

        expect(await screen.findByText('Copied')).toBeInTheDocument();
        expect(writeText).toHaveBeenCalledWith('https://example.test');
    });

    test('names the button by its label and describes it with a short target only', () => {
        const { rerender } = render(<CopyButton label="Copy URL" text="https://example.test" />);
        const button = screen.getByRole('button', { name: 'Copy URL' });
        expect(button).toHaveAccessibleDescription('https://example.test');

        rerender(<CopyButton label="Copy source" text={'<?php echo 1;\n'.repeat(50)} />);
        const long = screen.getByRole('button', { name: 'Copy source' });
        expect(long).not.toHaveAttribute('aria-describedby');
    });

    test('announces the copy in a polite live region and keeps the label', async () => {
        const user = userEvent.setup();
        vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });

        render(<CopyButton label="Copy URL" text="https://example.test" />);
        await user.click(screen.getByRole('button', { name: 'Copy URL' }));

        const status = await screen.findByRole('status');
        expect(status).toHaveTextContent('Copied');
        expect(status).toHaveAttribute('aria-live', 'polite');
        expect(screen.getByRole('button', { name: 'Copy URL' })).toBeInTheDocument();
    });

    test('SourceDrawer opens the file in a dialog and closes it', async () => {
        render(<SourceDrawer title="hello.php" content="<?php echo 1;" />);

        expect(screen.queryByRole('dialog')).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: 'View source' }));
        expect(screen.getByRole('dialog', { name: 'hello.php' })).toHaveTextContent('<?php echo 1;');
        await userEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

describe('ResourceSection', () => {
    const failed = { isPending: false, isFetching: false, isError: true };

    test('offers to try again when given onRetry', async () => {
        const onRetry = vi.fn();
        render(
            <ResourceSection title="Hooks" query={failed} isEmpty empty="None." errorText="Failed to load hooks." onRetry={onRetry}>
                {null}
            </ResourceSection>,
        );

        expect(screen.getByText('Failed to load hooks.')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(onRetry).toHaveBeenCalledOnce();
    });

    test('shows no retry link without onRetry', () => {
        render(
            <ResourceSection title="Hooks" query={failed} isEmpty empty="None." errorText="Failed to load hooks.">
                {null}
            </ResourceSection>,
        );

        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });
});

describe('right-to-left admin languages', () => {
    test('a table header starts on the same side as its column', () => {
        render(<Table columns={['File']}><tr><td>hello.php</td></tr></Table>);

        expect(screen.getByRole('columnheader', { name: 'File' })).toHaveStyle({ textAlign: 'start' });
    });

    test('source code stays left to right', async () => {
        render(<SourceDrawer title="hello.php" content="echo" />);
        await userEvent.setup().click(screen.getByRole('button', { name: 'View source' }));

        expect(screen.getByText('echo', { selector: 'pre *' }).closest('pre')).toHaveAttribute('dir', 'ltr');
    });
});
