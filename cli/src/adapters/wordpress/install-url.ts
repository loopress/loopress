import {isRecord} from '../../utils/narrow.js'

/**
 * The address of wp-admin and wp-login.php, from the REST index (`url` is the `siteurl` option).
 * Not the site's own when WordPress lives in its own directory (`https://example.com` served from
 * `https://example.com/wp`, the Bedrock layout), where `<site>/wp-admin/...` is a 404.
 * Same origin only: the index is public, and an administrator is about to log in there.
 */
export function installUrl(index: unknown, siteUrl: string): string {
  const url = isRecord(index) ? index.url : undefined
  if (typeof url !== 'string' || !URL.canParse(url) || new URL(url).origin !== new URL(siteUrl).origin) return siteUrl
  return url.endsWith('/') ? url.slice(0, -1) : url
}
