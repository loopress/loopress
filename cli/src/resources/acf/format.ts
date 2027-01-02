import {isDeepStrictEqual} from 'node:util'

import {isRecord} from '../../utils/narrow.js'

export const ACF_OBJECT_TYPES = ['field-groups', 'post-types', 'taxonomies', 'options-pages'] as const
export type AcfObjectType = (typeof ACF_OBJECT_TYPES)[number]

export function acfEndpoint(type: AcfObjectType): string {
  return `loopress/v1/acf/${type}`
}

// GET/DELETE route for a single object by key, used by `acf push` to read the object's current
// revision right before writing it (see acf/push.ts, #234). Create/update both go through
// acfEndpoint() (a POST), the controller resolves create-vs-update server-side via `key`.
export function acfObjectEndpoint(type: AcfObjectType, key: string): string {
  return `${acfEndpoint(type)}/${key}`
}

// POST route returning local objects the way the site would store them, defaults filled in,
// nothing saved (see state.ts's acfStateProvider).
export function acfNormalizeEndpoint(type: AcfObjectType): string {
  return `loopress/v1/acf/normalize/${type}`
}

// Deliberately loose: ACF's own export JSON is large, deeply nested, and versioned by ACF
// itself (new settings appear across ACF releases). We only need `key` for filenames/identity;
// everything else round-trips through pull/push untouched, so there's no generated type for it
// (see the plan for why: shadowing ACF's own schema would be an ongoing losing battle, and the
// shared schema:types compiler options (additionalProperties: false) would be actively wrong here).
export function getAcfKey(data: Record<string, unknown>): null | string {
  return typeof data.key === 'string' && data.key.trim() !== '' ? data.key : null
}

type AcfField = Record<string, unknown> & {key?: unknown; name?: unknown}

function topLevelFields(group: unknown): Map<string, AcfField> {
  const fields = isRecord(group) ? group.fields : undefined
  const byKey = new Map<string, AcfField>()
  for (const field of Array.isArray(fields) ? fields : []) {
    if (isRecord(field) && typeof field.key === 'string') byKey.set(field.key, field)
  }

  return byKey
}

function label(field: AcfField): string {
  return typeof field.name === 'string' && field.name !== '' ? field.name : String(field.key)
}

// A changed field group's top-level fields, matched by `key` and named by `name` (a repeater's
// sub-field change shows as its parent changing). Only for the dry-run preview: the push itself
// always sends the whole group.
export function acfFieldChanges(before: unknown, after: unknown): {added: string[]; changed: string[]; removed: string[]} {
  const old = topLevelFields(before)
  const next = topLevelFields(after)
  const changes = {added: [] as string[], changed: [] as string[], removed: [] as string[]}
  for (const [key, field] of next) {
    if (!old.has(key)) changes.added.push(label(field))
    else if (!isDeepStrictEqual(old.get(key), field)) changes.changed.push(label(field))
  }

  for (const [key, field] of old) if (!next.has(key)) changes.removed.push(label(field))
  return changes
}

// The maps whose order shows on the site: choices (and their option groups) and keyed layouts.
type OrderedMap = 'choices' | 'layouts' | undefined

function orderedMap(name: string, parent: OrderedMap): OrderedMap {
  if (name === 'choices' || parent === 'choices') return 'choices'
  return name === 'layouts' ? 'layouts' : undefined
}

// `value` with its ordered maps turned into wrapped entry lists, so that a deep comparison sees their
// order. The wrapper keeps a map different from a real list of pairs.
function withOrder(value: unknown, map: OrderedMap): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => withOrder(item, undefined))
  if (!isRecord(value)) return value
  const entries = Object.entries(value).map(([name, child]) => [name, withOrder(child, orderedMap(name, map))])
  return map === undefined ? Object.fromEntries(entries) : {ordered: entries}
}

// Deep equality that also sees a reorder of `choices` or keyed `layouts`.
export function isSameAcf(a: unknown, b: unknown, map?: OrderedMap): boolean {
  return isDeepStrictEqual(withOrder(a, map), withOrder(b, map))
}

// `layouts` written as a list: withDefaultBindings() gave it "0", "1"... names, read it back as a list.
function asList(value: unknown): unknown {
  const isNumbered = isRecord(value) && Object.keys(value).every((name, index) => name === String(index))
  return isNumbered ? Object.values(value) : value
}

// What a pull writes over a file the site no longer matches: the site's object, with every part that
// did not change kept as the file wrote it, and the defaults the file leaves out still left out.
// `normalized` is the file as ACF would store it, which tells a default from a real change.
export function keepAcfFileForm(file: unknown, normalized: unknown, site: unknown, map?: OrderedMap): unknown {
  if (isSameAcf(normalized, site, map)) return file
  const stored = Array.isArray(file) ? asList(normalized) : normalized
  const current = Array.isArray(file) ? asList(site) : site
  if (Array.isArray(file) && Array.isArray(stored) && Array.isArray(current)) {
    return current.map((item: unknown, index) => {
      // Fields, sub fields and layouts are matched by key: one added or moved must not shift the others.
      const key = isRecord(item) ? item.key : undefined
      const at = typeof key === 'string' ? file.findIndex((other) => isRecord(other) && other.key === key) : index
      const from = typeof key === 'string' ? stored.findIndex((other) => isRecord(other) && other.key === key) : index
      return at === -1 || from === -1 ? item : keepAcfFileForm(file[at], stored[from], item)
    })
  }

  if (!isRecord(file) || !isRecord(normalized) || !isRecord(site)) return site
  const known = Object.keys(file).filter((name) => Object.hasOwn(site, name))
  const added = Object.keys(site).filter((name) => !Object.hasOwn(file, name) && !isDeepStrictEqual(normalized[name], site[name]))
  // An ordered map follows the site's order, the rest keeps the file's.
  const names = map === undefined ? [...known, ...added] : Object.keys(site).filter((name) => known.includes(name) || added.includes(name))
  const kept = names.map((name): [string, unknown] => [name, keepAcfFileForm(file[name], normalized[name], site[name], orderedMap(name, map))])
  return Object.fromEntries(kept)
}

// SCF stores `allow_in_bindings: false` on a field that does not say, ACF does not know the key.
// An absent key is that default: comparisons add it to every field, on both sides, so a file
// written without it reads the same as the site's copy.
export function withDefaultBindings(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => withDefaultBindings(item))
  if (!isRecord(value)) return value
  const copy: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (key === 'layouts' && isRecord(child)) {
      // Keyed layouts: each value is a layout, whose own sub_fields need the default.
      copy[key] = Object.fromEntries(Object.entries(child).map(([name, layout]) => [name, withDefaultBindings(layout)]))
    } else {
      copy[key] = ['fields', 'layouts', 'sub_fields'].includes(key) ? withDefaultBindings(child) : child
    }
  }

  if (typeof copy.key === 'string' && copy.key.startsWith('field_') && typeof copy.type === 'string' && !Object.hasOwn(copy, 'allow_in_bindings')) {
    copy.allow_in_bindings = false
  }

  return copy
}
