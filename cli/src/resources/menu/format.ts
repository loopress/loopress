import {z} from 'zod'

export const MENU_ENDPOINT = 'loopress/v1/menus'
export const MENU_LOCATIONS_ENDPOINT = 'loopress/v1/menu-locations'

export function menuEndpoint(slug: string): string {
  return `${MENU_ENDPOINT}/${encodeURIComponent(slug)}`
}

// Only the three item types MenuService resolves by identity: `object`/`objectSlug` are the
// target's own post type/taxonomy and slug for `post_type`/`taxonomy`, never a raw
// `_menu_item_object_id` (not portable between environments, see MenuService's docblock); `url`
// is only meaningful for `custom`. `children` is the item's own nested items, in order, not a
// flat parent-id list, so the file stays a readable tree and a sensible git diff.
export type MenuItem = {
  children: MenuItem[]
  classes: string[]
  description: string
  object: null | string
  objectSlug: null | string
  target: string
  title: string
  type: 'custom' | 'post_type' | 'taxonomy'
  url: null | string
  xfn: string
}

export type Menu = {
  items: MenuItem[]
  name: string
  // Opaque content hash of `name` + `items`, only ever compared for equality (see `menu push`'s
  // conditional-write precondition, #234). Bookkeeping only, like `warnings`: never part of the
  // tracked configuration, so diffing ignores it too (see resource-state.ts's MENU_VOLATILE_KEYS).
  revision: string
  slug: string
  // Diagnostics only (a dangling item, an unsupported item type, a custom URL pointing
  // off-environment): never part of the tracked configuration, see resource-state.ts.
  warnings: string[]
}

// location => menu slug, or null when unassigned. Scoped to whichever theme is active on
// whichever environment answered the request (a theme_mod, see MenuService::getLocations()).
// Location slug -> assigned menu slug, null for an unassigned location.
export const MENU_LOCATIONS = z.record(z.string(), z.string().nullable())

export type MenuLocations = z.infer<typeof MENU_LOCATIONS>

export function getMenuSlug(data: Record<string, unknown>): null | string {
  return typeof data.slug === 'string' && data.slug.trim() !== '' ? data.slug : null
}

const quoted = (keys: string[]): string => keys.map((key) => `"${key}"`).join(', ')

// `warnings` is server bookkeeping that older pulls wrote into the file: accepted, never pushed.
const MENU_FILE_KEYS = new Set(['$schema', 'items', 'name', 'slug', 'warnings'])

// A misspelled key ("itmes") must never push as an empty menu: `items` is required (an
// intentionally empty menu is `"items": []`) and an unknown top-level key is refused.
export function menuFileProblem(data: Record<string, unknown>): null | string {
  const unknown = Object.keys(data).filter((key) => !MENU_FILE_KEYS.has(key))
  if (unknown.length > 0) return `unknown ${unknown.length === 1 ? 'key' : 'keys'}: ${quoted(unknown)} (a menu file holds "slug", "name" and "items")`
  if (!('items' in data)) return 'missing "items" (an empty menu is "items": [])'
  if (!Array.isArray(data.items)) return '"items" must be an array'
  return null
}
