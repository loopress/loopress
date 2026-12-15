import { describe, expect, test, vi } from 'vitest';
import { render } from '@testing-library/react';
import { AppShell, HEADER_SELECTOR } from './AppShell';

vi.unmock('@wordpress/admin-ui');

// The sticky header offset targets the header structurally, because admin-ui's class names are
// hashed CSS-module names. A dependency bump that moves the header fails here, not on a site.
describe('AppShell', () => {
    test('the header selector matches exactly one element: the page header', () => {
        const { container } = render(
            <AppShell edition="Full" tabs={[{ name: 'overview', title: 'Overview' }]} activeTab="overview">
                body
            </AppShell>,
        );

        const matches = container.querySelectorAll(HEADER_SELECTOR);
        expect(matches).toHaveLength(1);
        expect(matches[0]?.querySelector('h1')).not.toBeNull();
        expect(matches[0]?.querySelector('nav')).not.toBeNull();
    });
});
