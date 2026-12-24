import pMap from 'p-map'

import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {isNotFoundError, SITE_REQUEST_CONCURRENCY} from '../../adapters/wordpress/wp-client.js'
import {isRecord} from '../../utils/narrow.js'
import {type LocalOption, optionEndpoint, parseLocalOption, type RemoteOption} from './format.js'

// Unlike most providers, remote() has no "everything" endpoint to read: GET /options only
// lists names, never values (by design, see OptionsController), so both sides compare exactly
// the locally tracked set, read from `dir` on the remote side too (see ResourceStateProvider's
// docstring). `readonly` is a local policy flag with no WordPress counterpart, left out of both
// sides so it can never itself show up as drift.
const WORDPRESS_DECIDED_AUTOLOAD = new Set(['auto', 'auto-off', 'auto-on'])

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
  // "auto" spellings mean WordPress decides, and reports what it decided: equal to the site's value
  // by design, but only against the site (remote() keeps the raw value for snapshots and diffs
  // between two sites).
  matchSite(local, remote) {
    return new Map(
      [...local].map(([name, entry]) => {
        const siteEntry = remote.get(name)
        if (!isRecord(entry) || !isRecord(siteEntry) || typeof entry.autoload !== 'string' || !WORDPRESS_DECIDED_AUTOLOAD.has(entry.autoload)) return [name, entry]
        return [name, {...entry, autoload: siteEntry.autoload}]
      }),
    )
  },
  async remote(wp, onWarn, dir, ids = []) {
    const files = await loadFiles<LocalOption>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse: parseLocalOption,
    })
    const named = new Set(files.map(({name}) => name))
    const tracked: Array<Pick<LocalOption, 'name' | 'refs'>> = [...files, ...ids.filter((id) => !named.has(id)).map((name) => ({name}))]

    const options = await pMap(
      tracked,
      async ({name, refs}) => {
        try {
          // With the file's refs, so post references compare as paths on both sides.
          const option = await wp.get<RemoteOption>(optionEndpoint(name, refs))
          return [name, {autoload: option.autoload, value: option.value}] as const
        } catch (error) {
          if (!isNotFoundError(error)) throw error
          // Absent on this environment (never pushed here, or deleted there): left out of the
          // map, which reads as "removed" on this side, exactly the right signal.
          return null
        }
      },
      {concurrency: SITE_REQUEST_CONCURRENCY},
    )

    return new Map(options.filter((option) => option !== null))
  },
  resource: 'option',
  title: 'Options',
}
