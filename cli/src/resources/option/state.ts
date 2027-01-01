import pMap from 'p-map'

import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {isNotFoundError, protectedReason, SITE_REQUEST_CONCURRENCY} from '../../adapters/wordpress/wp-client.js'
import {isRecord} from '../../utils/narrow.js'
import {defaultRefsFor, type LocalOption, optionEndpoint, parseLocalOption, protectedOptionWarning, type RemoteOption, snapshotRefs, withoutSiteOnlyKeys} from './format.js'

const WORDPRESS_DECIDED_AUTOLOAD = new Set(['auto', 'auto-off', 'auto-on'])

const AUTOLOAD_BEFORE_6_6 = new Map([
  ['no', 'off'],
  ['yes', 'on'],
])

const currentAutoload = (autoload: string) => AUTOLOAD_BEFORE_6_6.get(autoload) ?? autoload

export function isSameAutoload(file: unknown, site: unknown): boolean {
  if (typeof file !== 'string' || typeof site !== 'string') return false
  return WORDPRESS_DECIDED_AUTOLOAD.has(file) || currentAutoload(file) === currentAutoload(site)
}

const isEmptyList = (sidebar: unknown) => Array.isArray(sidebar) && sidebar.length === 0

// WordPress removes a sidebar no theme registers from `sidebars_widgets` once it holds no widget, on
// its own (opening Appearance > Widgets is enough): an empty sidebar and a missing one say the same.
// `entry` with the empty sidebars `like` has, and without those it hasn't.
export function matchEmptySidebars<T extends {value?: unknown}>(name: string, entry: T, like: {value?: unknown}): T {
  const {value} = entry
  const other = like.value
  // Arrays pass isRecord, and rebuilding one below would turn it into an object.
  if (name !== 'sidebars_widgets' || !isRecord(value) || !isRecord(other) || Array.isArray(value) || Array.isArray(other)) return entry
  return {
    ...entry,
    value: Object.fromEntries([
      ...Object.entries(value).filter(([id, sidebar]) => !isEmptyList(sidebar) || Object.hasOwn(other, id)),
      ...Object.entries(other).filter(([id, sidebar]) => isEmptyList(sidebar) && !Object.hasOwn(value, id)),
    ]),
  }
}

// Unlike most providers, remote() has no "everything" endpoint to read: GET /options only
// lists names, never values (by design, see OptionsController), so both sides compare exactly
// the locally tracked set, read from `dir` on the remote side too (see ResourceStateProvider's
// docstring). `readonly` is a local policy flag with no WordPress counterpart, left out of both
// sides so it can never itself show up as drift.
// The tracked options the site refused to hand out, per state read from it: neither side of a
// comparison with that state holds them.
const refusedBy = new WeakMap<ResourceState, Set<string>>()

const comparable = (state: ResourceState, remote: ResourceState): ResourceState =>
  new Map([...state].filter(([name]) => !refusedBy.get(remote)?.has(name)))

// A state saved by an older version still holds what is no longer read from the site.
const readSaved = (saved: ResourceState): ResourceState =>
  new Map([...saved].map(([name, entry]) => [name, isRecord(entry) ? {...entry, value: withoutSiteOnlyKeys(name, entry.value)} : entry]))

export const optionStateProvider: ResourceStateProvider = {
  dirKind: 'option',
  fileExtension: '.json',
  async local(dir, onWarn) {
    const entries = await loadFiles<{autoload: string; name: string; value: unknown}>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse(raw) {
        const option = parseLocalOption(raw)
        return {autoload: option.autoload, name: option.name, value: option.value}
      },
    })

    const state: ResourceState = new Map()
    for (const {autoload, name, value} of entries) state.set(name, {autoload, value})
    return state
  },
  // A sidebar WordPress dropped by itself since the baseline is no edit.
  matchBaseline(saved, remote) {
    return new Map(
      [...comparable(readSaved(saved), remote)].map(([name, entry]) => {
        const siteEntry = remote.get(name)
        if (!isRecord(entry) || !isRecord(siteEntry)) return [name, entry]
        return [name, matchEmptySidebars(name, entry, siteEntry)]
      }),
    )
  },
  matchPeer: comparable,
  readSaved,
  // "auto" spellings mean WordPress decides, and reports what it decided: equal to the site's value
  // by design. `yes`/`no` are how WordPress stores `on`/`off` before 6.6. Only against the site:
  // remote() keeps the raw value for snapshots and diffs between two sites.
  matchSite(local, remote) {
    return new Map(
      [...comparable(local, remote)].map(([name, entry]) => {
        const siteEntry = remote.get(name)
        if (!isRecord(entry) || !isRecord(siteEntry)) return [name, entry]
        const matched = matchEmptySidebars(name, entry, siteEntry)
        return [name, isSameAutoload(entry.autoload, siteEntry.autoload) ? {...matched, autoload: siteEntry.autoload} : matched]
      }),
    )
  },
  readsTrackedOnly: true,
  async remote(wp, onWarn, dir, ids, payload) {
    const files = await loadFiles<LocalOption>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse: parseLocalOption,
    })
    const named = new Set(files.map(({name}) => name))
    const saved = snapshotRefs(payload)
    // An item of the snapshot is read with the snapshot's refs, whatever its file declares today.
    const snapshotIds = new Set(payload ? ids : [])
    const tracked: Array<Pick<LocalOption, 'name' | 'refs'>> = [
      ...files.map(({name, refs}) => ({name, refs: snapshotIds.has(name) ? saved.get(name) : refs})),
      ...(ids ?? []).filter((id) => !named.has(id)).map((name) => ({name, refs: saved.get(name)})),
    ]

    const refused = new Set<string>()
    const options = await pMap(
      tracked,
      async ({name, refs}) => {
        try {
          // With its refs, so post references compare as paths on both sides.
          const option = await wp.get<RemoteOption>(optionEndpoint(name, refs))
          return [name, {autoload: option.autoload, value: withoutSiteOnlyKeys(name, option.value)}] as const
        } catch (error) {
          const reason = protectedReason(error)
          if (reason !== undefined) {
            onWarn(protectedOptionWarning(name, reason, dir))
            refused.add(name)
            return null
          }

          if (!isNotFoundError(error)) throw error
          // Absent on this environment (never pushed here, or deleted there): left out of the
          // map, which reads as "removed" on this side, exactly the right signal.
          return null
        }
      },
      {concurrency: SITE_REQUEST_CONCURRENCY},
    )

    const state: ResourceState = new Map(options.filter((option) => option !== null))
    refusedBy.set(state, refused)
    return state
  },
  resource: 'option',
  async snapshotPayload(dir, ids = []) {
    // The files left out were already reported when the state was read.
    const files = await loadFiles<LocalOption>(dir, {extension: '.json', onSkip() {/* reported */}, parse: parseLocalOption})
    const named = new Set(files.map(({name}) => name))
    const refs = Object.fromEntries([
      ...files.map((file) => [file.name, file.refs] as const),
      ...ids.filter((id) => !named.has(id)).map((id) => [id, defaultRefsFor(id)] as const),
    ].filter(([, declared]) => declared !== undefined))
    return {refs}
  },
  title: 'Options',
}
