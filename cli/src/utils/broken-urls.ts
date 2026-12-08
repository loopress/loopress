import {type DeclaredArgs} from './declared-type-format.js'

export type BrokenUrl = {path: string; reason: string}

export const REDIRECT_RECIPE_URL = 'https://docs.loopress.dev/cookbook/site-as-code/redirects-after-a-rename/'

// The URL prefix a post type or taxonomy is served under, or undefined when it has no URLs of its
// own. WordPress defaults `rewrite` to true, which means the type's own slug.
function rewritePrefix(slug: string, args: DeclaredArgs): string | undefined {
  if (args.public === false && args.publicly_queryable !== true) return undefined

  const {rewrite} = args
  if (rewrite === false) return undefined
  if (typeof rewrite === 'object' && rewrite !== null && 'slug' in rewrite && typeof rewrite.slug === 'string' && rewrite.slug !== '') {
    return rewrite.slug.split('/').filter(Boolean).join('/')
  }

  return slug
}

// The paths a push of `local` over `remote` stops serving: the prefix of a post type or taxonomy
// whose `rewrite.slug` changed (or whose rewrite was turned off). A type new to the site had no
// URLs to lose. Warns only, a rename is sometimes intended.
export function changedRewriteUrls(
  local: Array<{args: DeclaredArgs; slug: string}>,
  remote: Array<{args: DeclaredArgs; slug: string}>,
  noun: string,
): BrokenUrl[] {
  const remoteBySlug = new Map(remote.map((item) => [item.slug, item.args]))
  const broken: BrokenUrl[] = []

  for (const item of local) {
    const before = remoteBySlug.get(item.slug)
    if (before === undefined) continue

    const oldPrefix = rewritePrefix(item.slug, before)
    if (oldPrefix === undefined || oldPrefix === rewritePrefix(item.slug, item.args)) continue

    broken.push({path: `/${oldPrefix}/`, reason: `the rewrite slug of the ${noun} ${item.slug} changes`})
  }

  return broken
}

export function brokenUrlWarning({path}: BrokenUrl): string {
  return `${path} will return 404 after this push. Add a redirect: ${REDIRECT_RECIPE_URL}`
}
