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
});
