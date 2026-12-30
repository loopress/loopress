import got from 'got'

import {withSpinner} from '../../render/spinner.js'
import {errorMessage, isRecord} from '../../utils/narrow.js'
import {installUrl} from './install-url.js'
import {responseOf} from './wp-client.js'

export const REQUEST_TIMEOUT_MS = 10_000

/**
 * WordPress 7.0 is the first version that accepts a loopback `http://127.0.0.1` success_url on
 * authorize-application.php whatever the site's environment type (wp_is_authorize_application_redirect_url_valid).
 * Earlier versions only accept it when WP_ENVIRONMENT_TYPE is `local`, which isn't exposed publicly,
 * so a 6.x site is sent to manual entry even though a local one would have worked.
 */
const MIN_BROWSER_AUTH_MAJOR = 7

// `wpUrl`: where WordPress itself is installed, see `installUrl`.
export type DiagnosticResult = {ok: false; reason: string} | {ok: true; wpUrl: string}

type WpIndexResponse = undefined | {authentication?: Record<string, unknown>; url?: unknown}

/**
 * Pre-flight checks run by `lps doctor`, and before the browser authorization flow so that failures
 * (unreachable site, blocked REST API, Application Passwords disabled) surface as an
 * actionable message instead of a confusing timeout once the browser is already open.
 *
 * Whether Application Passwords are enabled can only be read from the `wp-json/` index:
 * WordPress adds `authentication['application-passwords']` there when the feature is on
 * (WP core, rest_add_application_passwords_to_index). The authorize-application.php page
 * can't be probed for this instead, it sits behind the admin login wall, so an unauthenticated
 * request just gets redirected to wp-login.php and never reaches the check that would say
 * whether the feature is disabled.
 *
 * `browserAuth`: also check that WordPress is recent enough for that browser flow, which says
 * nothing about a site whose credentials are already stored.
 */
export async function diagnoseWpSite(siteUrl: string, {browserAuth = true}: {browserAuth?: boolean} = {}): Promise<DiagnosticResult> {
  let index: WpIndexResponse
  try {
    index = await withSpinner(`Checking ${siteUrl}`, () =>
      got.get(`${siteUrl}/wp-json/`, {timeout: {request: REQUEST_TIMEOUT_MS}}).json<WpIndexResponse>(),
    )
  } catch (error) {
    if (responseOf(error).statusCode === 500) {
      return {
        ok: false,
        reason: `WordPress answers 500 at ${siteUrl}/wp-json/, most likely a PHP fatal error in a theme or a plugin, which the server's PHP error log names. If it comes from the Loopress child theme, \`lps theme child rollback\` restores the version before the last push, even while the site is down. (${errorMessage(error)})`,
      }
    }

    if (await answersRestRoute(siteUrl)) {
      return {
        ok: false,
        reason: `The WordPress REST API does not answer at ${siteUrl}/wp-json/, only at ${siteUrl}/?rest_route=/. The site may use Plain permalinks (choose another structure in wp-admin, Settings > Permalinks, and save), or something in front of WordPress blocks /wp-json/. (${errorMessage(error)})`,
      }
    }

    return {
      ok: false,
      reason: `Could not reach the WordPress REST API at ${siteUrl}/wp-json/. The site may be unreachable, or a security plugin may be blocking it. (${errorMessage(error)})`,
    }
  }

  if (!isRecord(index?.authentication?.['application-passwords'])) {
    return {
      ok: false,
      reason: `Application Passwords are not available on ${siteUrl}. The site may be older than WordPress 5.6, require HTTPS, or have the feature disabled by a plugin or filter.`,
    }
  }

  const version = browserAuth ? await detectWpVersion(siteUrl) : undefined
  if (version && Number(version.split('.', 1)[0]) < MIN_BROWSER_AUTH_MAJOR) {
    return {
      ok: false,
      reason: `${siteUrl} runs WordPress ${version}. Before WordPress ${MIN_BROWSER_AUTH_MAJOR}.0, WordPress refuses to send the Application Password back to the CLI on this machine (http://127.0.0.1), so authorizing in the browser is not possible. Create an Application Password in wp-admin (Users > Profile) and enter it below.`,
    }
  }

  return {ok: true, wpUrl: installUrl(index, siteUrl)}
}

// WordPress always answers its REST API at `?rest_route=/`, and at `/wp-json/` only with a
// permalink structure other than Plain.
async function answersRestRoute(siteUrl: string): Promise<boolean> {
  try {
    const index = await withSpinner(`Checking ${siteUrl}`, () =>
      got.get(`${siteUrl}/?rest_route=/`, {timeout: {request: REQUEST_TIMEOUT_MS}}).json<unknown>(),
    )
    return isRecord(index) && Array.isArray(index.namespaces)
  } catch {
    return false
  }
}

/**
 * Best effort, from the public generator tag: the feed's `<generator>` first, then the home page
 * `<meta name="generator">`. Security plugins often strip both, in which case this returns
 * undefined and the browser flow is attempted anyway.
 */
async function detectWpVersion(siteUrl: string): Promise<string | undefined> {
  const sources = [
    {pattern: /<generator>[^<]*[?&]v=(\d+(?:\.\d+)*)/u, url: `${siteUrl}/feed/`},
    {pattern: /<meta name="generator" content="WordPress (\d+(?:\.\d+)*)/u, url: `${siteUrl}/`},
  ]

  // In order, stopping at the first source that names a version.
  const from = async (index: number): Promise<string | undefined> => {
    const source = sources[index]
    if (!source) return undefined
    try {
      const body = await withSpinner(`Checking ${siteUrl}`, () =>
        got.get(source.url, {timeout: {request: REQUEST_TIMEOUT_MS}}).text(),
      )
      const version = source.pattern.exec(body)?.[1]
      if (version) return version
    } catch {
      // Feed disabled or page unreachable: try the next source.
    }

    return from(index + 1)
  }

  return from(0)
}
