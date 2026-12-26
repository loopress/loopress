import {basename} from 'node:path'

import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {omit, readJson} from '../../adapters/state/json-state.js'
import {isRecord} from '../../utils/narrow.js'
import {getMenuSlug, MENU_ENDPOINT, MENU_LOCATIONS_ENDPOINT} from './format.js'

// Every item's post_type/taxonomy target is already resolved to `object`/`objectSlug` by the
// REST layer (MenuService), never a raw `_menu_item_object_id`, so the exported tree is already
// portable and compared as-is. `warnings` is diagnostic (a dangling item, an off-environment
// custom URL, ...), not tracked configuration, so it's dropped before comparing, the same
// "volatile key" treatment ACF/forms/redirects give their own server-computed fields. `revision`
// (#234) is bookkeeping for menu push's conditional-write precondition, not tracked configuration
// either: it's a pure hash of name + items, so it never disagrees when they don't, but a local
// file pulled before this field existed simply wouldn't have it, which must never show up as
// drift on its own.
const MENU_VOLATILE_KEYS = ['revision', 'warnings'] as const
// The reserved local filename for menu locations, see commands/menu/pull.ts.
const MENU_LOCATIONS_FILE = 'menu-locations'

export function canonicalMenu(menu: Record<string, unknown>): Record<string, unknown> {
  const canonical = omit(menu, MENU_VOLATILE_KEYS)
  return Array.isArray(canonical.items) ? {...canonical, items: canonical.items.map((item) => canonicalItem(item))} : canonical
}

// A `custom` item has no target: the site stores `object` and `objectSlug` as null whatever the
// file says, so a hand-written `"object": "custom"`, or no `objectSlug`, must not read as drift
// (and make every push write the menu again).
function canonicalItem(item: unknown): unknown {
  if (!isRecord(item)) return item
  const children = Array.isArray(item.children) ? {children: item.children.map((child) => canonicalItem(child))} : {}
  return item.type === 'custom' ? {...item, ...children, object: null, objectSlug: null} : {...item, ...children}
}

export const menuStateProvider: ResourceStateProvider = {
  dirKind: 'menu',
  fileExtension: '.json',
  fileName(id) {
    if (id === MENU_LOCATIONS_FILE) return `${id}.json`
    return id.startsWith('menu/') ? `${id.slice('menu/'.length)}.json` : undefined
  },
  lastSeenKey: (id) => (id.startsWith('menu/') ? id.slice('menu/'.length) : id),
  async local(dir, onWarn) {
    const state: ResourceState = new Map()

    const entries = await loadFiles<{file: string; value: Record<string, unknown>}>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse: (raw, filePath) => ({file: basename(filePath, '.json'), value: readJson(raw)}),
    })
    for (const {file, value} of entries) {
      if (file === MENU_LOCATIONS_FILE) {
        // An absent file reads like `{}`: locations are additive, and a pull writes none for a theme without any.
        if (Object.keys(value).length > 0) state.set(MENU_LOCATIONS_FILE, value)
        continue
      }

      const slug = getMenuSlug(value) ?? `local:${file}`
      state.set(`menu/${slug}`, canonicalMenu(value))
    }

    return state
  },
  async remote(wp) {
    const state: ResourceState = new Map()

    const menus = await wp.get<Array<Record<string, unknown>>>(MENU_ENDPOINT)
    for (const menu of menus) {
      const slug = getMenuSlug(menu)
      if (slug !== null) state.set(`menu/${slug}`, canonicalMenu(menu))
    }

    const locations = await wp.get<Record<string, unknown>>(MENU_LOCATIONS_ENDPOINT)
    if (Object.keys(locations).length > 0) state.set(MENU_LOCATIONS_FILE, locations)

    return state
  },
  // The site lists every registered location, null when it holds no menu: one registered since the
  // baseline (a hook, a theme switch) reads as unassigned there too, and one gone is no edit.
  matchBaseline(baseline, remote) {
    const registered = remote.get(MENU_LOCATIONS_FILE)
    if (!isRecord(registered)) {
      // The active theme registers no location (a theme switch): no edit, and no deletion.
      const next = new Map(baseline)
      next.delete(MENU_LOCATIONS_FILE)
      return next
    }

    const before = baseline.get(MENU_LOCATIONS_FILE)
    const known = isRecord(before) ? before : {}
    return new Map(baseline).set(MENU_LOCATIONS_FILE, Object.fromEntries(Object.keys(registered).map((location) => [location, known[location] ?? null])))
  },
  // A kept file may name locations the active theme does not register (a theme switch): `menu
  // push` leaves them out, so they are no difference either.
  matchSite(local, remote) {
    const file = local.get(MENU_LOCATIONS_FILE)
    if (!isRecord(file)) return local
    const registered = remote.get(MENU_LOCATIONS_FILE)
    const known = Object.fromEntries(Object.entries(file).filter(([location]) => isRecord(registered) && Object.hasOwn(registered, location)))
    const next = new Map(local)
    if (Object.keys(known).length > 0) next.set(MENU_LOCATIONS_FILE, known)
    else next.delete(MENU_LOCATIONS_FILE)
    return next
  },
  resource: 'menu',
  title: 'Menus',
}
