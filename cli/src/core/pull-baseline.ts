import {dirname, resolve} from 'node:path'

import type {CommandContext} from '../ports/command-context.js'
import type {ResourceState} from './diff-state.js'

import {readLastSeen, writeLastSeen} from '../adapters/state/last-seen.js'
import {isRecord} from '../utils/narrow.js'
import {getResourceStateProvider} from './resource-state.js'

// Keys to record as last seen once the pull has written its files, per resource.
// `seenOnly`: keys the site still has, or had, that this pull did not write (a declined orphan
// removal, a skipped option): kept in the recorded keys for orphan detection, never read back
// into the state baseline. `asRead`: fields of a written entry where the file deliberately differs
// from the site, recorded with the value the pull read there.
export type PendingSeen = Map<string, {asRead?: Map<string, Record<string, unknown>>; extraStateIds: Set<string>; keys: Set<string>; scope?: string; seenOnly?: Set<string>}>

export type BaselineContext = Pick<CommandContext, 'rootDir' | 'warn' | 'wp'> & {
  envName: string
  siteUrl: string
}

const noWarn = (): void => {/* warned by the pull itself */}

// Records what the site holds after a pull, the baseline of the next push's outside-edits
// guard and the reference for which local files a later pull may delete. Best effort: a
// failure only warns, the pull itself is done.
export async function commitLastSeen(ctx: BaselineContext, pending: PendingSeen, dir: string): Promise<void> {
  const rootDir = resolve(process.cwd(), ctx.rootDir)
  await Promise.all(
    [...pending].map(async ([resource, {asRead, extraStateIds, keys, scope, seenOnly}]) => {
      try {
        const state = await writtenState(ctx, rootDir, resource, {asRead, dir, extraStateIds, keys, scope})
        await writeLastSeen(rootDir, resource, ctx.envName, {keys: [...keys, ...(seenOnly ?? [])], state, ...(scope && {scope})})
      } catch (error) {
        ctx.warn(`Could not record what ${ctx.siteUrl} holds for ${resource}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }),
  )
}

// What the outside change check compares against after a pull: what the pull wrote, read back from the files
// with the provider's own `local`, never a second read of the site. A site change between the
// pull's list read and now must stay visible to the guard. An id the site lists but this pull
// did not write (excluded, unreadable) keeps its previous baseline, or the site's value on a
// first record.
async function writtenState(
  ctx: BaselineContext,
  rootDir: string,
  resource: string,
  pulled: {asRead: Map<string, Record<string, unknown>> | undefined; dir: string; extraStateIds: Set<string>; keys: Set<string>; scope: string | undefined},
): Promise<ResourceState> {
  const {dir} = pulled
  const provider = getResourceStateProvider(resource)
  const previous = (await readLastSeen(rootDir, resource, ctx.envName))?.state
  // ACF's `dir` is one type's, its provider reads the parent of every type.
  const written = await provider.local(resource === 'acf' ? dirname(dir) : dir, noWarn, ctx.wp)
  const remote = await provider.remote(ctx.wp, noWarn, dir)
  // ACF reads every type at once, a pull of some types records only theirs. Except on the
  // first record: the other types then have no baseline at all, and without one the push
  // guard would take each of their ids for an item created outside Loopress.
  const {scope} = pulled
  const listed = resource === 'acf' && scope && previous !== undefined ? [...remote].filter(([key]) => key.startsWith(scope)) : [...remote]
  // A pulled Global Styles file with no customization reads back as no entry: that absence is
  // what the pull wrote, so it records no baseline. Falling back to the site's value read since
  // would take a site edit made in between for the expected state.
  const emptyIsWritten = resource === 'theme-style'
  return new Map(
    listed.flatMap(([id, value]): Array<[string, unknown]> => {
      const pulledId = pulled.keys.has(id) || pulled.extraStateIds.has(id)
      const mine = pulledId ? written.get(id) : undefined
      const read = pulled.asRead?.get(id)
      if (mine !== undefined) return [[id, read && isRecord(mine) ? {...mine, ...read} : mine]]
      if (pulledId && emptyIsWritten) return []
      return [[id, previous?.get(id) ?? value]]
    }),
  )
}
