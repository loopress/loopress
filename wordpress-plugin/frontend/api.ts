import { __ } from '@wordpress/i18n';

export class ApiError extends Error {
    output?: string;
    status?: number;
    constructor(message: string, output?: string, status?: number) {
        super(message);
        this.name = 'ApiError';
        this.output = output;
        this.status = status;
    }
}

// The plugin escapes its error messages, and React escapes text again: without this, the page
// shows `&quot;`. A textarea holds text only: the browser decodes the entities, no tag is created.
function decodeEntities(text: string): string {
    const holder = document.createElement('textarea');
    holder.innerHTML = text;
    return holder.value;
}

function errorMessage(body: Record<string, unknown> | undefined, status: number): string {
    if (typeof body?.error === 'string') return decodeEntities(body.error);
    // WordPress's own refusal, not the plugin's: the nonce printed in the page lives a day at most.
    if (body?.code === 'rest_cookie_invalid_nonce') return __('This page has been open for too long, reload it.', 'loopress');
    return `HTTP ${status}`;
}

export async function apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
    if (!window.loopressData) {
        throw new ApiError('Loopress data unavailable. Please reload the page.');
    }
    const { apiUrl, nonce } = window.loopressData;
    // With plain permalinks the REST URL is index.php?rest_route=/loopress/v1: the path's own
    // parameters then follow with `&`, a second `?` would be part of the route.
    const url = `${apiUrl}${apiUrl.includes('?') ? path.replace('?', '&') : path}`;
    const response = await fetch(url, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            'X-WP-Nonce': nonce,
            ...options.headers,
        },
    });

    const body = await response.json().catch(() => undefined) as Record<string, unknown> | undefined;

    if (!response.ok) {
        throw new ApiError(
            errorMessage(body, response.status),
            typeof body?.output === 'string' ? decodeEntities(body.output) : undefined,
            response.status,
        );
    }

    // A PHP notice printed before the JSON, a maintenance or login page: read as an empty answer,
    // every list would say that nothing was pushed.
    if (body === undefined) {
        throw new ApiError(
            __("This site's answer could not be read: it is not JSON. A PHP notice printed on the page (display_errors) or a maintenance page can cause it.", 'loopress'),
            undefined,
            response.status,
        );
    }

    return body as T;
}
