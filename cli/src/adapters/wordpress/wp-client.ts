import got, {type Got, type OptionsOfTextResponseBody, type Response} from 'got'
import {Buffer} from 'node:buffer'

import {withSpinner} from '../../render/spinner.js'
import {parseResponseBody} from '../../utils/json-contract.js'
import {causeOf, errorCode, isRecord} from '../../utils/narrow.js'

export const REQUEST_TIMEOUT_MS = 30_000
// Most requests in flight at once to one site: a loop over every tracked option must not flood a live site.
// `WpClient` enforces it on every request, so pools nested in each other cannot add up past it. A pool
// that sizes itself with it only avoids queueing more work than can be sent.
export const SITE_REQUEST_CONCURRENCY = 6

type Limit = <T>(task: () => Promise<T>) => Promise<T>

// First in, first out. A finished task hands its slot straight to the next one.
function createLimit(max: number): Limit {
  let active = 0
  const waiting: Array<() => void> = []
  return async (task) => {
    if (active < max) active++
    else await new Promise<void>((resolve) => { waiting.push(resolve) })
    try {
      return await task()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}

// Per site, not per client: one command can build several clients for the same site.
const siteLimits = new Map<string, Limit>()

function siteLimit(siteUrl: string): Limit {
  const site = new URL(siteUrl).href.replace(/\/$/u, '')
  const limit = siteLimits.get(site) ?? createLimit(SITE_REQUEST_CONCURRENCY)
  siteLimits.set(site, limit)
  return limit
}

type HttpMethod = 'delete' | 'get' | 'post' | 'put'

// The environments allowed to talk plain HTTP are the ones of type "local" (the same type
// `lps dev` targets), never decided by the environment's name nor by the URL's host. Locality is
// a property of the configured environment's type, not of a hostname or a label, so a real remote
// site can never opt into cleartext just by resolving to a `.local`/loopback-looking name.
export const LOCAL_ENVIRONMENT_NAME = 'local'

export function isLocalEnvironment(environment: undefined | {type?: string}): boolean {
  return environment?.type === 'local'
}

// Hosts that look local: loopback, private ranges, a single-label host (a Docker service name)
// and the suffixes local tools serve sites on. Plain HTTP also needs a type "local" (below), this
// is the part decided before any request, whatever the config says.
const LOCAL_SUFFIXES = ['.localhost', '.test', '.local', '.internal', '.lan', '.home.arpa', '.ddev.site', '.lndo.site']

export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replaceAll(/^\[|\]$/gu, '').replace(/\.$/u, '')
  if (host === '' ) return false
  if (host === '::1') return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u.exec(host)
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])]
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  }

  if (host.includes(':')) return false
  if (!host.includes('.')) return true
  return host === 'localhost' || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))
}

export const PLAIN_HTTP_HOST_MESSAGE =
  'Plain HTTP is allowed only for a local host (localhost, a private IP, a single-label name, or a .test, .local, .internal, .lan, .home.arpa, .ddev.site or .lndo.site name). Use HTTPS, or a local host name.'

// Throws when a URL would send credentials in cleartext: http:// for any environment not of type
// "local", or any host that does not look local. The trust boundary is here, at the client, so a hand-edited config.json or
// loopress.json cannot bypass the check the interactive prompt also applies.
export function assertSecureSiteUrl(siteUrl: string, environment: undefined | {name?: string; type?: string}): void {
  let parsed: URL
  try {
    parsed = new URL(siteUrl)
  } catch {
    throw new Error(`Invalid site URL: ${siteUrl}`)
  }

  if (parsed.protocol === 'http:' && isLocalEnvironment(environment) && !isLocalHost(parsed.hostname)) {
    throw new Error(`Refusing to send credentials over plain HTTP to ${parsed.hostname}: the Application Password would travel in cleartext. ${PLAIN_HTTP_HOST_MESSAGE}`)
  }

  if (parsed.protocol === 'http:' && !isLocalEnvironment(environment)) {
    throw new Error(
      `Refusing to send credentials over plain HTTP for the "${environment?.name ?? 'unknown'}" environment: the Application Password would travel in cleartext. Use HTTPS. Plain HTTP is allowed only for an environment of type "local".`,
    )
  }
}

// Asks the plugin to run this request without the child theme's files (its ChildThemeSkip, which
// honors it on the routes `lps theme child rollback` uses only).
export const SKIP_CHILD_THEME_HEADER = 'X-Loopress-Skip-Child-Theme'

/**
 * HTTP client for a WordPress site's REST API.
 * Paths are relative to `<site>/wp-json/`, e.g. `loopress/v1/snippets` or `wp/v2/plugins`.
 */
export class WpClient {
  private client: Got
  private readonly limit: Limit
  private readonly onChildThemeSkip: (() => void) | undefined
  private readonly secrets: string[]
  private readonly siteUrl: string
  private skipsChildTheme = false

  constructor(
    siteUrl: string,
    token: string,
    environment?: {name?: string; type?: string},
    // Turns the skip on: a read answered 500 is sent again without the child theme. When that
    // answers, this is called once and every later request skips it from the start.
    onChildThemeSkip?: () => void,
  ) {
    assertSecureSiteUrl(siteUrl, environment)
    this.limit = siteLimit(siteUrl)
    this.onChildThemeSkip = onChildThemeSkip
    this.siteUrl = siteUrl
    const basic = Buffer.from(token).toString('base64')
    const password = token.slice(token.indexOf(':') + 1)
    // An Application Password has 24 characters, but a Basic Auth plugin accepts the account's own.
    // Under 8 characters, blanking the password alone would blank ordinary words.
    this.secrets = [basic, token, ...(password.length >= 8 ? [password] : [])].filter((secret) => secret !== '')
    this.client = got.extend({
      // Every path is under `prefixUrl`: a full URL would take the credentials to another host.
      allowAbsoluteUrls: false,
      headers: {Authorization: `Basic ${basic}`},
      prefixUrl: `${siteUrl}/wp-json`,
      timeout: {request: REQUEST_TIMEOUT_MS},
    })
  }

  async delete<T = unknown>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('delete', path, undefined, options)
  }

  async get<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('get', path, undefined, options)
  }

  // Fetches every page of a paginated WP REST collection by walking `?page=N`, stopping on the
  // first short page or on WordPress core's 400 "rest_post_invalid_page_number" past the last
  // one. `path` may already carry query params. Use for `wp/v2/*` list endpoints, which cap at
  // 100 items per request.
  async getAll<T>(path: string, options?: RequestOptions & {perPage?: number}): Promise<T[]> {
    const perPage = options?.perPage ?? 100
    const separator = path.includes('?') ? '&' : '?'
    const from = async (page: number): Promise<T[]> => {
      let batch: T[]
      try {
        batch = await this.get<T[]>(`${path}${separator}per_page=${perPage}&page=${page}`, options)
      } catch (error) {
        if (isInvalidPageNumber(error)) return []
        throw error
      }

      if (!Array.isArray(batch) || batch.length === 0) return []
      return batch.length < perPage ? batch : [...batch, ...(await from(page + 1))]
    }

    return from(1)
  }

  async post<T = unknown>(path: string, json?: Record<string, unknown>, options?: RequestOptions): Promise<T> {
    return this.request<T>('post', path, json, options)
  }

  // One GET as `lps measure` times it: no retry, which would hide a failure inside the time, and no
  // redirect followed, which would send the Application Password wherever the answer points.
  async probe(path: string): Promise<ProbeAnswer> {
    // Without the query, which can hold a private value: the error goes to a crash report too.
    const url = `${this.siteUrl}/wp-json/${path.split('?', 1)[0]}`
    try {
      return await withSpinner(`Waiting for ${new URL(this.siteUrl).host}`, () =>
        // The wait for a slot stays out of the measured time.
        this.limit(async () => {
          const start = performance.now()
          const {headers, statusCode} = await this.client(path, {followRedirect: false, retry: {limit: 0}, throwHttpErrors: false})
          const ms = performance.now() - start
          const header = (value: string | string[] | undefined) => (value === undefined ? undefined : this.redact(String(value)))
          // The query and the credentials of a redirect target can be secret (a signed URL).
          const location = header(headers.location)?.split(/[#?]/u, 1)[0]?.replace(/^([a-z]+:)?\/\/[^/]*@/iu, '$1//')
          return {location, ms, serverTiming: header(headers['server-timing']), status: statusCode}
        }),
      )
    } catch (error) {
      throw new Error(this.redact(formatWpError(error, url)), {cause: error})
    }
  }

  async put<T = unknown>(path: string, json?: Record<string, unknown>, options?: RequestOptions): Promise<T> {
    return this.request<T>('put', path, json, options)
  }

  // An error quotes the site's answer, and a debug page can echo the request's own headers: this
  // text goes to the terminal, to CI logs and to a crash report.
  private redact(message: string): string {
    let text = message
    for (const secret of this.secrets) text = text.replaceAll(secret, '[REDACTED]')
    return text
  }

  // Each decoded string of a JSON body, not its raw text: PHP escapes `/` as `\/`, so a secret
  // does not always read the same before decoding.
  private redactBody(body: string): string {
    try {
      return JSON.stringify(JSON.parse(body, (_key, value: unknown) => (typeof value === 'string' ? this.redact(value) : value)))
    } catch {
      return this.redact(body)
    }
  }

  private async request<T>(
    method: HttpMethod,
    path: string,
    json?: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<T> {
    const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS
    try {
      const response = await withSpinner(`Waiting for ${new URL(this.siteUrl).host}`, () =>
        this.limit(() => this.send(method, path, {json, timeout: {request: timeoutMs}, ...(options?.retry && {retry: options.retry})})),
      )
      const body = parseResponseBody<T>(response.body)
      const refusal = wpErrorInSuccess(body)
      if (refusal !== undefined) {
        throw new WpErrorBodyError(
          this.redact(`Request failed on ${this.siteUrl}/wp-json/${path}: the site answered ${response.statusCode} with an error: ${refusal.message}`),
          {status: refusal.status},
        )
      }

      return body
    } catch (error) {
      if (error instanceof WpErrorBodyError) throw error
      // A JSON.parse error quotes a piece of the answer, maybe a cut credential `redact` cannot
      // recognise: neither its message nor the error itself is kept.
      if (error instanceof SyntaxError) {
        // eslint-disable-next-line preserve-caught-error -- the cause is what would leak
        throw new Error(`Request to ${this.siteUrl}/wp-json/${path} failed: the site's answer is not valid JSON.`)
      }

      // Callers also read the answer off `cause` and print parts of it (a 422's `error`).
      const response = isRecord(error) ? error.response : undefined
      if (isRecord(response) && typeof response.body === 'string') response.body = this.redactBody(response.body)
      throw new Error(this.redact(formatWpError(error, `${this.siteUrl}/wp-json/${path}`, timeoutMs)), {cause: error})
    }
  }

  // A write is never sent again: a 500 does not say whether its route ran. It skips the child theme
  // from its first try when a read before it had to.
  private async send(method: HttpMethod, path: string, options: OptionsOfTextResponseBody): Promise<Response<string>> {
    try {
      return await this.client(path, {...options, method})
    } catch (error) {
      const retries = method === 'get' && !this.skipsChildTheme && responseOf(error).statusCode === 500
      if (!retries || !this.onChildThemeSkip) throw error
      const client = this.client.extend({headers: {[SKIP_CHILD_THEME_HEADER]: '1'}})
      let response: Response<string>
      try {
        response = await client(path, {...options, method, retry: {limit: 0}})
      } catch {
        // Not the child theme, or a plugin too old to skip it: the first answer is the one to report.
        throw error
      }

      this.client = client
      this.skipsChildTheme = true
      this.onChildThemeSkip()
      return response
    }
  }
}

export type ProbeAnswer = {location?: string | undefined; ms: number; serverTiming?: string | undefined; status: number}

type RequestOptions = {
  // `{limit: 0}` for a write that would be refused when sent twice.
  retry?: {limit: number}
  timeoutMs?: number
}

class WpErrorBodyError extends Error {
  override name = 'WpErrorBodyError'

  // `status`: the body's `data.status`, not the HTTP one. Not exposed as `cause.response`: a 4xx
  // there reads as "nothing was written", which a 200 answer does not prove.
  readonly status: number

  constructor(message: string, options: ErrorOptions & {status: number}) {
    super(message, options)
    this.status = options.status
  }
}

// A 2xx whose body is a serialized WP_Error (`{code, message, data: {status: 4xx|5xx}}`): a
// security or cache plugin, or a filter on `rest_pre_dispatch`, answered in place of the route.
// Taken as data, a write that never happened reads as done (and a create's missing id renames
// the local file to `NaN-...`). Returns the error, or undefined for a real answer.
function wpErrorInSuccess(body: unknown): undefined | {message: string; status: number} {
  if (!isRecord(body) || typeof body.code !== 'string' || typeof body.message !== 'string') return undefined
  const status = isRecord(body.data) ? body.data.status : undefined
  return typeof status === 'number' && status >= 400 ? {message: `${body.message} (${body.code}, ${status})`, status} : undefined
}

export function isNotFoundError(error: unknown): boolean {
  return responseOf(causeOf(error)).statusCode === 404
}

// The site answered 4xx: it refused the request (validation, a stale revision, a missing right)
// before acting on it. A 5xx, a timeout or a cut connection says nothing about what it applied.
export function isClientError(error: unknown): boolean {
  const status = responseOf(causeOf(error)).statusCode
  return status !== undefined && status >= 400 && status < 500
}

// Authenticated but missing the capability the endpoint needs (e.g. `list_users`).
export function isForbiddenError(error: unknown): boolean {
  if (error instanceof WpErrorBodyError) return error.status === 403
  return responseOf(causeOf(error)).statusCode === 403
}

// A 403 whose body is not a WordPress JSON error (`code`/`message`) nor a Loopress `error`
// refusal: the answer of a firewall (ModSecurity, Imunify360, Wordfence...) in front of PHP.
export function isFirewallBlock(error: unknown): boolean {
  return isFirewallResponse(responseOf(causeOf(error)))
}

function isFirewallResponse({body, statusCode}: {body?: string | undefined; statusCode?: number | undefined}): boolean {
  if (statusCode !== 403) return false
  const parsed = parseBody(body)
  return typeof parsed.code !== 'string' && typeof parsed.message !== 'string' && typeof parsed.error !== 'string'
}

// WordPress core answers the authenticated request with this `code` when Application
// Passwords are turned off for the user (a security plugin, `wp_is_application_passwords_available`
// filter or the user's role), as opposed to `incorrect_password`/`invalid_username` for bad credentials.
export function isApplicationPasswordsDisabled(error: unknown): boolean {
  return parseBody(responseOf(causeOf(error)).body).code === 'application_passwords_disabled_for_user'
}

// A 404 a Loopress controller raises on purpose, identified by its JSON body's `error` field
// (e.g. `{"error": "composer.lock not found"}` from ComposerController). Narrower than
// isNotFoundError: a bare 404 also covers the route being absent because the plugin isn't
// installed or predates the feature, which callers must still surface normally.
export function isApplicative404(error: unknown, marker: string): boolean {
  return isNotFoundError(error) && parseBody(responseOf(causeOf(error)).body).error === marker
}

// A 409 a Loopress controller tags with a `code`, for a refusal the CLI can act on (e.g.
// `loopress_page_not_managed`, which `lps page push` offers to take over).
export function isConflictCode(error: unknown, code: string): boolean {
  const {body, statusCode} = responseOf(causeOf(error))
  return statusCode === 409 && parseBody(body).code === code
}

// A 412: the write's `expectedRevision` is no longer what the site holds, so nothing was written.
export function isStaleRevision(error: unknown): boolean {
  return responseOf(causeOf(error)).statusCode === 412
}

// A 422 a Loopress controller raises with an `error` message (e.g. an option reference that
// points at a post missing on this environment): the message, or undefined for any other error.
export function unprocessableReason(error: unknown): string | undefined {
  const {body, statusCode} = responseOf(causeOf(error))
  const reason = parseBody(body).error
  return statusCode === 422 && typeof reason === 'string' ? reason : undefined
}

// A 403 the plugin raises with an `error` message (an option holding a credential): the message,
// or undefined for any other error, WordPress's own `code`/`message` refusals included.
export function protectedReason(error: unknown): string | undefined {
  const {body, statusCode} = responseOf(causeOf(error))
  const reason = parseBody(body).error
  return statusCode === 403 && typeof reason === 'string' ? reason : undefined
}

export function isTimeoutError(error: unknown): boolean {
  const cause = causeOf(error)
  return isRecord(cause) && cause.name === 'TimeoutError'
}

// WordPress core answers 400 with this `code` when `?page=N` is past the last page of a
// collection, which is how `WpClient.getAll` knows it has walked them all.
export function isInvalidPageNumber(error: unknown): boolean {
  return parseBody(responseOf(causeOf(error)).body).code === 'rest_post_invalid_page_number'
}

// The HTTP response a got error carries, read structurally so a mocked error reads the same.
export function responseOf(error: unknown): {body?: string | undefined; statusCode?: number | undefined} {
  const response = isRecord(error) ? error.response : undefined
  if (!isRecord(response)) return {}
  return {
    body: typeof response.body === 'string' ? response.body : undefined,
    statusCode: typeof response.statusCode === 'number' ? response.statusCode : undefined,
  }
}

// A response body's top-level JSON fields, or none when it isn't JSON.
export function parseBody(body: string | undefined): Record<string, unknown> {
  if (!body) return {}
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function formatWpError(error: unknown, url: string, timeoutMs: number = REQUEST_TIMEOUT_MS): string {
  const {body, statusCode: status} = responseOf(error)

  if (status === 401 || status === 403) return formatAuthError(status, body, url)

  if (status === 404) return formatNotFoundError(body, url)

  if (status !== undefined) {
    const reason = extractServerErrorMessage(body)
    return reason ? `Request failed (${status}) on ${url}: ${reason}` : `Request failed (${status}) on ${url}.`
  }

  if (isRecord(error) && error.name === 'TimeoutError') {
    return `Request timed out after ${timeoutMs / 1000}s on ${url}. Is the site reachable?`
  }

  // A 2xx that JSON.parse refused (parseResponseBody): WordPress served a page instead of the route.
  if (error instanceof SyntaxError) return notRestMessage(url, 'with something else than JSON')

  const code = errorCode(error)
  const reason = code ? NETWORK_ERROR_HINTS[code] : undefined
  // The site, not the endpoint: every resource fails the same way when the site is down, so
  // `lps diff` can print it once (see DiffCommand.report).
  if (reason) return `Could not reach ${new URL(url).origin}: ${reason}. Run \`lps doctor\` to check the environment.`

  // Node leaves `message` empty on some network errors (an AggregateError over IPv4 + IPv6):
  // fall back to the error code so the reason is never blank.
  const message = isRecord(error) && typeof error.message === 'string' ? error.message : ''
  return `Request to ${url} failed: ${message || (code ?? String(error))}`
}

function formatNotFoundError(body: string | undefined, url: string): string {
  if (isWebPage(body)) return notRestMessage(url, '404 with a web page')

  const reason = extractServerErrorMessage(body)
  return reason
    ? `Request failed (404) on ${url}: ${reason}`
    : `Endpoint not found (404) on ${url}. Is the required plugin installed and up to date on the site?`
}

function formatAuthError(status: number, body: string | undefined, url: string): string {
  if (isFirewallResponse({body, statusCode: status})) return firewallMessage(url)
  if (status === 401 && isWebPage(body)) return httpAuthMessage(url)

  // A Loopress controller's own `{"error": ...}` on a 403 is a deliberate refusal of this one
  // request (e.g. OptionsController protecting a secret-looking option), not bad credentials:
  // pointing at `lps project config` there sends the user the wrong way. WordPress core's own
  // auth failures use `{code, message}` instead and keep the credentials hint.
  const refusal = extractLoopressError(body)
  if (refusal) return `Request refused (${status}) on ${url}: ${refusal}`

  return `Authentication failed (${status}) on ${url}. Check your credentials with \`lps project config\`.`
}

// A 403 that is not a WordPress JSON error never came from WordPress: a web application
// firewall answered before PHP ran, and no credential change will fix it.
function firewallMessage(url: string): string {
  return `Request blocked (403) on ${url}: the response is not a WordPress error, so a firewall or security plugin (ModSecurity, Imunify360, Wordfence) probably blocked the request. Allow-list the request or your IP in the firewall, then retry.`
}

// The site answered, but not WordPress's REST API: `/wp-json/` is not routed at all. A Loopress or
// core route that is only missing answers a JSON `rest_no_route`.
function notRestMessage(url: string, answer: string): string {
  return `${url} answered ${answer}: the WordPress REST API is not served there. ${PLAIN_PERMALINKS_HINT} Run \`lps doctor\` to check the environment.`
}

const PLAIN_PERMALINKS_HINT =
  'On a site with Plain permalinks, choose another structure in wp-admin (Settings > Permalinks) and save.'

// The web server's own login page (an .htpasswd in front of a staging site) uses the same
// `Authorization` header as an Application Password, so no credential can pass both.
function httpAuthMessage(url: string): string {
  return `Request blocked (401) on ${url}: the answer is a web page, not a WordPress error, so the web server probably asks for its own password (HTTP authentication) before WordPress runs. Exclude \`/wp-json/\` from it: it uses the same header as the Application Password.`
}

function isWebPage(body: string | undefined): boolean {
  return body?.trimStart().startsWith('<') ?? false
}

const NETWORK_ERROR_HINTS: Record<string, string> = {
  ECONNREFUSED: 'connection refused, the site may be down',
  ECONNRESET: 'connection reset by the server',
  ENOTFOUND: 'host not found, check the URL',
  ETIMEDOUT: 'connection timed out',
}

// Also a refusal from a Loopress permission check, a WP_Error with a `loopress_` code
// (`{code, message}`): e.g. a code route on a multisite network, which needs a super admin.
function extractLoopressError(body: string | undefined): string | undefined {
  const {code, error, message} = parseBody(body)
  const refusal = typeof code === 'string' && code.startsWith('loopress_') ? message : error
  return typeof refusal === 'string' && refusal.trim() ? decodeEntities(refusal) : undefined
}

// Plugin exception messages go through esc_html() (WordPress coding standards require it for
// anything thrown), so quotes and ampersands reach the JSON body as entities. They're meant for
// a terminal here, not an HTML page. `&amp;` last, so "&amp;quot;" stays a literal "&quot;".
export function decodeEntities(text: string): string {
  return text
    .replaceAll('&quot;', '"')
    .replaceAll('&#039;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

// The Loopress plugin's own controllers reply with `{"error": "..."}`; a WP_Error-based
// core response (e.g. an uncaught fatal formatted by WordPress itself) uses `{"message": "..."}`.
// Surfacing this is what makes a deliberately clear server-side error (e.g. "Multiple snippet
// plugins are active...") actually reach the user instead of a bare, unhelpful status code.
//
// Some controllers (ComposerController::sync(), notably) pair a short, generic `error` (e.g.
// "Sync failed.") with the real detail in a separate `output` field (the raw Composer trace),
// specifically so a caller that only reads `error` doesn't see it, which is exactly what this
// function used to do, hiding the one piece of text that actually explains the failure.
function extractServerErrorMessage(body: string | undefined): string | undefined {
  const parsed = parseBody(body)

  // WP core's own generic body for a route it never registered (e.g. a plugin too old to
  // expose this endpoint yet) is never more useful than the "is the plugin up to date?"
  // fallback below; surfacing it verbatim buries a version-skew mismatch behind text that
  // reads like the endpoint doesn't exist at all, pointing the user in the wrong direction.
  if (parsed.code === 'rest_no_route') return undefined

  const reason = parsed.error ?? parsed.message
  const summary = typeof reason === 'string' && reason.trim() ? decodeEntities(reason) : undefined
  const detail = typeof parsed.output === 'string' && parsed.output.trim() ? parsed.output.trim() : undefined

  if (summary && detail) return `${summary}\n${detail}`
  return summary ?? detail
}
