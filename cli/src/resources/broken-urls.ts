import type {DeclaredArgs} from '../core/declared-type-format.js'

export type BrokenUrl = {path: string; reason: string}

export const REDIRECT_RECIPE_URL = 'https://docs.loopress.dev/cookbook/site-as-code/redirects-after-a-rename/'

export type RewriteContext = {
  // WordPress defaults `public` to false for a post type and to true for a taxonomy.
  defaultPublic: boolean
  // The site's permalink front, the part of `permalink_structure` before the first tag
  // (`/blog/` for `/blog/%postname%/`, `/` for `/%postname%/`), as WP_Rewrite computes it.
  front: string
}

// The permalink front of a `permalink_structure`, or undefined for plain permalinks (no rewrite
// rules at all, so no prefix to lose).
export function permalinkFront(structure: string): string | undefined {
  if (structure === '') return undefined
  const tag = structure.indexOf('%')
  return tag === -1 ? structure : structure.slice(0, tag)
}

// The URL path a post type or taxonomy is served under, or undefined when it has no URLs of its
// own. Unset arguments take WordPress's registration defaults: `publicly_queryable` follows
// `public`, `rewrite` is the type's own slug, `with_front` is true.
function rewritePrefix(slug: string, args: DeclaredArgs, {defaultPublic, front}: RewriteContext): string | undefined {
  const isPublic = typeof args.public === 'boolean' ? args.public : defaultPublic
  const queryable = typeof args.publicly_queryable === 'boolean' ? args.publicly_queryable : isPublic
  if (!queryable) return undefined

  const {rewrite} = args
  if (rewrite === false) return undefined

  const options = typeof rewrite === 'object' && rewrite !== null ? rewrite : undefined
  const custom = options !== undefined && 'slug' in options && typeof options.slug === 'string' && options.slug !== '' ? options.slug : undefined
  const base = custom === undefined ? slug : custom.split('/').filter(Boolean).join('/')
  const withFront = !(options !== undefined && 'with_front' in options && options.with_front === false)
  return `${withFront ? front : '/'}${base}/`
}

// The paths a push of `local` over `remote` stops serving: the prefix of a post type or taxonomy
// whose rewrite prefix changed (or whose rewrite was turned off). A type new to the site had no
// URLs to lose. Warns only, a rename is sometimes intended.
export function changedRewriteUrls(
  local: Array<{args: DeclaredArgs; slug: string}>,
  remote: Array<{args: DeclaredArgs; slug: string}>,
  noun: string,
  context: RewriteContext,
): BrokenUrl[] {
  const remoteBySlug = new Map(remote.map((item) => [item.slug, item.args]))
  const broken: BrokenUrl[] = []

  for (const item of local) {
    const before = remoteBySlug.get(item.slug)
    if (before === undefined) continue

    const oldPrefix = rewritePrefix(item.slug, before, context)
    if (oldPrefix === undefined || oldPrefix === rewritePrefix(item.slug, item.args, context)) continue

    broken.push({path: oldPrefix, reason: `the rewrite slug of the ${noun} ${item.slug} changes`})
  }

  return broken
}

export function brokenUrlWarning({path}: BrokenUrl): string {
  return `${path} will return 404 after this push. Add a redirect: ${REDIRECT_RECIPE_URL}`
}
