// What an `lps <resource> push` does to each item, decided before anything is written: create it,
// change it, leave it as the site already holds it (skipped), remove it (a mirroring push), or
// refuse it because the site changed outside Loopress since the baseline (--overwrite accepts).
// Pure: the caller reads the local files, the site and the baseline, and applies the plan
// (PushCommand). The production guard is not part of it: it runs before anything is read.
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'

import type {ResourceState} from './diff-state.js'

import {isRecord} from '../utils/narrow.js'

// One item of the plan, against the site's current state. `removed` only comes from a push that
// mirrors the project (the child theme): every other push leaves site-only items alone.
// `site` (a dry run's `changed` items): a fingerprint of the site's current value. The same dry run
// a moment later gives another one when the site changed in between, which the MCP server checks
// before it applies a confirmed push.
export type PushChange = {id: string; site?: string; status: 'changed' | 'created' | 'removed' | 'unchanged'}

export type PushPlanInput = {
  // What this machine last saw of the site (last-seen, or the latest snapshot's after-state).
  // Undefined: no baseline, the outside-edit check falls back to the site's push log
  // (pushLogOverwrites).
  baseline?: ResourceState | undefined
  local: ResourceState
  mirror?: boolean
  overwrite: boolean
  // The site-only ids this push deletes (a pruning push: hooks, routes). They count for the
  // outside-edit check like the ids it writes.
  prunes?: ((id: string) => boolean) | undefined
  remote: ResourceState
  // The ids this push writes, for a push that leaves some local items out (`lps page push <slug>`,
  // readonly options, `lps acf push --type`). Every local id when undefined.
  writes?: ((id: string) => boolean) | undefined
}

export type PushPlan = {
  changes: PushChange[]
  // Ids changed on the site since the baseline that this push would overwrite. Empty with
  // --overwrite, the flag that accepts them.
  refused: {flag: '--overwrite'; ids: string[]}
}

export function planPush(input: PushPlanInput): PushPlan {
  const refused = input.overwrite || input.baseline === undefined ? [] : outsideEdits(input.local, input.remote, input.baseline, {prunes: input.prunes, writes: input.writes})
  return {changes: pushChanges(input.local, input.remote, input), refused: {flag: '--overwrite', ids: refused}}
}

export function pushChanges(local: ResourceState, remote: ResourceState, options: {mirror?: boolean | undefined; writes?: ((id: string) => boolean) | undefined} = {}): PushChange[] {
  const changes: PushChange[] = local
    .keys()
    .filter((id) => options.writes?.(id) ?? true)
    .map((id): PushChange => {
      if (!remote.has(id)) return {id, status: 'created'}
      return {id, status: isDeepStrictEqual(local.get(id), remote.get(id)) ? 'unchanged' : 'changed'}
    })
    .toArray()
  if (options.mirror) {
    for (const id of remote.keys()) if (!local.has(id)) changes.push({id, status: 'removed'})
  }

  return changes.toSorted((a, b) => a.id.localeCompare(b.id))
}

export function withSiteFingerprints(changes: PushChange[], remote: ResourceState): PushChange[] {
  return changes.map((change) => (change.status === 'changed' ? {...change, site: fingerprint(remote.get(change.id))} : change))
}

// Keys sorted: the site does not promise their order. By code unit, as localeCompare calls some
// distinct keys equal and would leave them in the site's order.
function fingerprint(value: unknown): string {
  const sorted = JSON.stringify(value, (_key, item: unknown) =>
    isRecord(item) && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).toSorted(([a], [b]) => (a < b ? -1 : 1))) : item,
  ) as string | undefined
  return createHash('sha256').update(sorted ?? '').digest('hex').slice(0, 16)
}

// A resource's own reason not to write one item, decided before anything is written: a form the
// site would strip, an id that may come from another site, a snippet a push would move out of its
// location. `flag` accepts it. The apply writes the other items, reports each refused one as
// failed with its reason, then fails the push.
export type PushRefusal = {flag: '--force' | '--overwrite'; id: string; reason: string}

// The refusals of `items` (`reason` returns undefined for an item it accepts). None with the flag
// that accepts them.
export function planRefusals<T>(items: T[], id: (item: T) => string, reason: (item: T) => string | undefined, overwrite: boolean): PushRefusal[] {
  if (overwrite) return []
  return items.flatMap((item) => {
    const refused = reason(item)
    return refused === undefined ? [] : [{flag: '--overwrite' as const, id: id(item), reason: refused}]
  })
}

// The items a real push leaves out because the site already holds them as they are in the files
// (#649). A dry run keeps every item: its preview already says which ones are unchanged.
export function splitUnchanged<T>(items: T[], id: (item: T) => string, changes: PushChange[]): {unchanged: number; write: T[]} {
  const unchanged = new Set(changes.filter((change) => change.status === 'unchanged').map((change) => change.id))
  const write = items.filter((item) => !unchanged.has(id(item)))
  return {unchanged: items.length - write.length, write}
}

// A change made on the site outside Loopress (wp-admin, another tool) since the baseline. Flags an
// id the baseline holds and the site no longer has (deleted there, this push would bring it back),
// and an id when both hold:
// - the site no longer matches the baseline, and
// - this push would write a different value over it (local differs from the site), so a `pull`
//   that already brought the change into the local files is no reason to stop.
// A site-only id counts only when this push deletes it (`prunes`): one added or edited on the site
// since the baseline (a teammate's push from a checkout this one has not merged) would otherwise
// be pruned unseen. Every other site-only id is left alone by the push. An id this push writes
// and the site still lists counts only with readable content: a file listed without its content
// (too large to send) can't be compared, so it would otherwise block every push. A pruned one needs no content: its deletion can't be undone,
// so a name the baseline does not hold is enough.
export function outsideEdits(
  local: ResourceState,
  remote: ResourceState,
  baseline: ResourceState,
  {prunes, writes}: Pick<PushPlanInput, 'prunes' | 'writes'> = {},
): string[] {
  const overwritten = local
    .keys()
    .filter((id) => {
      if (writes?.(id) === false) return false
      if (!remote.has(id)) return baseline.has(id)
      return remote.get(id) !== undefined && !sameEntry(remote, baseline, id) && !sameEntry(local, remote, id)
    })
  const pruned = siteOnlyPruned(local, remote, prunes).filter((id) => !sameEntry(remote, baseline, id))
  return [...overwritten, ...pruned]
}

// The site-only ids a pruning push deletes. An empty local directory prunes nothing: the push
// refuses it first, naming the path.
export function siteOnlyPruned(local: ResourceState, remote: ResourceState, prunes: PushPlanInput['prunes']): string[] {
  if (!prunes || local.size === 0) return []
  return remote.keys().filter((id) => !local.has(id) && prunes(id)).toArray()
}

// The resource-level check for a machine with no baseline: the site's push log says the resource
// drifted, and this push would change at least one object.
export function pushLogOverwrites(local: ResourceState, remote: ResourceState, writes?: (id: string) => boolean): boolean {
  return local.keys().some((id) => (writes?.(id) ?? true) && !sameEntry(local, remote, id))
}

function sameEntry(left: ResourceState, right: ResourceState, id: string): boolean {
  return left.has(id) === right.has(id) && isDeepStrictEqual(left.get(id), right.get(id))
}
