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

const MAX_SLUG_LENGTH = 200

// What remove_accents() turns into letters and Unicode does not decompose.
const LETTERS: Record<string, string> = {'×': 'x', ß: 's', æ: 'ae', đ: 'd', ð: 'd', ħ: 'h', ı: 'i', ł: 'l', ø: 'o', œ: 'oe', þ: 'th'}

// Removes nested tags too ("<<a>b>" leaves nothing), in one pass over the text.
function stripTags(text: string): string {
  const kept: string[] = []
  const opened: number[] = []
  for (const letter of text) {
    if (letter === '>' && opened.length > 0) {
      kept.length = opened.pop() ?? 0
      continue
    }

    if (letter === '<') opened.push(kept.length)
    kept.push(letter)
  }

  return kept.join('')
}

// Characters sanitize_title() also replaces or removes when the slug holds them percent-encoded.
const SPECIAL = /[\u{A0}\u{2013}\u{2014}¡«®°´»¿©\u{2018}-\u{201F}…‹›™]/u

// The slug WordPress stores for a menu created with this one: a copy of its sanitize_title().
// A letter outside the Latin alphabet is stored percent-encoded, so an encoded slug stays as it is.
function storedSlug(slug: string): string {
  const letters = stripTags(slug)
    .replaceAll(/%(?![\da-f]{2})/giu, '')
    .toLowerCase()
    .normalize('NFD')
    .replaceAll(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replaceAll(/[×ßæđðħıłøœþ]/gu, (letter) => LETTERS[letter] ?? '')
    .replaceAll(/&[^&;]+;/gu, '')
    .replaceAll(/%c2%[ab][\da-f]|%e2%(?:80|84)%[89ab][\da-f]/gu, (octets) => {
      const letter = decodeURIComponent(octets)
      return SPECIAL.test(letter) ? letter : octets
    })
    .replaceAll(/[\s./\u{2013}\u{2014}]+/gu, '-')
    .replaceAll(/[^%\w\u{80}-\u{10FFFF}-]|[¡«®°´»¿©\u{2018}-\u{201F}…‹›™]/gu, '')

  let stored = ''
  // A percent escape is one unit: cut in two, the suggested slug would be refused again.
  for (const letter of letters.match(/%[\da-f]{2}|./gsu) ?? []) {
    const encoded = letter > '\u{7F}' ? encodeURIComponent(letter).toLowerCase() : letter
    if (stored.length + encoded.length > MAX_SLUG_LENGTH) break
    stored += encoded
  }

  return stored.replaceAll(/-+/gu, '-').replaceAll(/^-|-$/gu, '')
}

// WordPress would store another slug than the file's, and the next pull would write a second file.
function slugProblem(slug: string): null | string {
  const stored = storedSlug(slug)
  if (stored === slug) return null
  if (stored === '') return `"slug": ${JSON.stringify(slug)} holds no letter or digit WordPress keeps in a slug`
  return `"slug": ${JSON.stringify(slug)} would be stored as "${stored}" by WordPress: write "slug": "${stored}"`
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
  const slug = getMenuSlug(data)
  return slug === null ? null : slugProblem(slug)
}
