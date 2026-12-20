import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { isBelow, PhpUpgradeBanner } from './PhpUpgradeBanner';

const nextPhp = { version: '8.3', from: 'January 2027', securityEnd: 'December 31, 2026' };

describe('PhpUpgradeBanner', () => {
    const original = window.loopressData;

    beforeEach(() => {
        window.loopressData = { ...original, nextPhp };
    });

    afterEach(() => {
        window.loopressData = original;
    });

    test('warns a site below the next minimum PHP', () => {
        window.loopressData.phpVersion = '8.2.29';

        render(<PhpUpgradeBanner />);

        expect(screen.getByText('Loopress will need PHP 8.3 from its first release of January 2027')).toBeTruthy();
        expect(screen.getByText(/This site runs PHP 8\.2\.29, which gets no security fixes after December 31, 2026\./)).toBeTruthy();
        expect(screen.getByRole('link', { name: /PHP end-of-life dates/ }).getAttribute('href')).toBe('https://endoflife.date/php');
    });

    test.each(['8.3.0', '8.4.1', '9.0.0'])('stays hidden on PHP %s', (phpVersion) => {
        window.loopressData.phpVersion = phpVersion;

        const { container } = render(<PhpUpgradeBanner />);

        expect(container.innerHTML).toBe('');
    });

    test('compares major and minor versions only', () => {
        expect(isBelow('8.2.99', '8.3')).toBe(true);
        expect(isBelow('7.4.33', '8.3')).toBe(true);
        expect(isBelow('8.3.0-dev', '8.3')).toBe(false);
        expect(isBelow('8.10.0', '8.3')).toBe(false);
    });
});
