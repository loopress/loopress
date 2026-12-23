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

export async function apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
    if (!window.loopressData) {
        throw new ApiError('Loopress data unavailable. Please reload the page.');
    }
    const { apiUrl, nonce } = window.loopressData;
    const response = await fetch(`${apiUrl}${path}`, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            'X-WP-Nonce': nonce,
            ...options.headers,
        },
    });

    const body = await response.json().catch(() => ({})) as Record<string, unknown>;

    if (!response.ok) {
        throw new ApiError(
            typeof body.error === 'string' ? decodeEntities(body.error) : `HTTP ${response.status}`,
            typeof body.output === 'string' ? decodeEntities(body.output) : undefined,
            response.status,
        );
    }

    return body as T;
}
