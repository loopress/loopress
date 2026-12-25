import { expect, test, vi } from 'vitest';

test('an older answer that arrives late does not replace a newer one', async () => {
    const answers: ((response: unknown) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => answers.push(resolve))));
    Object.assign(window, { loopressNotifications: { url: '/notifications', nonce: 'n', labels: {} } });
    document.body.innerHTML = '<span class="loopress-badge is-loading"></span>';
    const answer = (count: number) => ({ ok: true, json: async () => ({ count, items: [] }) });

    // @ts-expect-error a plain script, no module to type
    await import('../assets/notifications.js');
    window.dispatchEvent(new Event('loopress:notifications-changed'));
    answers[1]!(answer(0));
    answers[0]!(answer(1));
    await new Promise((resolve) => setTimeout(resolve));

    expect(document.querySelector('.loopress-badge')?.textContent).toBe('\u2713');
    vi.unstubAllGlobals();
});
