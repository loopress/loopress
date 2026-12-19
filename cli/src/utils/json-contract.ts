// The REST contract boundary of the WordPress and Loopress API clients: each endpoint's shape is
// the caller's `T`, not checked here. The one unchecked cast of a response body, kept in its own
// file so the lint exception in eslint.config.mjs covers nothing else.
export function parseResponseBody<T>(body: string): T {
  return (body ? JSON.parse(body) : undefined) as T
}
