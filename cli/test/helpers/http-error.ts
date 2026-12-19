// The shape `wpClient` rejects with on an HTTP error: got's error, its response under `cause`.
// isNotFoundError() and formatWpError() (src/adapters/wordpress/wp-client.ts) read `cause.response`.
export function httpError(statusCode: number, body?: string): Error {
  return new Error(`Request failed (${statusCode})`, {cause: {response: {body, statusCode}}})
}

// A 404 with no body, what a route answers for a resource the site does not have.
export function notFoundError(): Error {
  return new Error('not found', {cause: {response: {statusCode: 404}}})
}
