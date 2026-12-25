import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiFetch, ApiError } from './api';

function answer(status: number, body: unknown) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
}

describe('apiFetch', () => {
    beforeEach(() => {
        window.loopressData = { ...window.loopressData, apiUrl: 'https://site.test/wp-json/loopress/v1', nonce: 'n' };
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    // What a refused `composer require` really answers: the plugin escapes its error messages.
    test('reads an escaped error message and its output as plain text', async () => {
        answer(500, { error: 'Failed to install &lt;b&gt;.', output: 'affected by (&quot;PKSA-1&quot;), it&#039;s &amp;quot;' });

        const error = await apiFetch('/composer/require').catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ApiError);
        expect(error).toMatchObject({ message: 'Failed to install <b>.', output: 'affected by ("PKSA-1"), it\'s &quot;', status: 500 });
    });

    // Try again can never work with the nonce of a page left open for a day.
    test('says to reload the page when its nonce has expired', async () => {
        answer(403, { code: 'rest_cookie_invalid_nonce', message: 'Cookie check failed', data: { status: 403 } });

        await expect(apiFetch('/hook-files')).rejects.toThrow('This page has been open for too long, reload it.');
    });

    test.each([
        ['https://site.test/wp-json/loopress/v1', 'https://site.test/wp-json/loopress/v1/logs?source=sample'],
        ['https://site.test/index.php?rest_route=/loopress/v1', 'https://site.test/index.php?rest_route=/loopress/v1/logs&source=sample'],
    ])('sends a parameter with the REST URL %s', async (apiUrl, expected) => {
        window.loopressData = { ...window.loopressData, apiUrl };
        answer(200, {});

        await apiFetch('/logs?source=sample');

        expect(fetch).toHaveBeenCalledWith(expected, expect.anything());
    });

    test.each(['<br /><b>Deprecated</b>: x<br />[{"filename":"a"}]', '<html>Maintenance</html>', ''])('refuses a 200 that is not JSON: %s', async (body) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })));

        const error = await apiFetch('/hook-files').catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ApiError);
        expect(error).toMatchObject({ message: expect.stringContaining('could not be read'), status: 200 });
    });
});
