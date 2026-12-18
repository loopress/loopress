// What an `lps <resource> push` does to each item, decided before anything is written: create it,
// change it, leave it as the site already holds it (skipped), remove it (a mirroring push), or
// refuse it because the site changed outside Loopress since the baseline (--overwrite accepts).
// Pure: the caller reads the local files, the site and the baseline, and applies the plan
// (PushCommand). The production guard is not part of it: it runs before anything is read.
import {isDeepStrictEqual} from 'node:util'

import {type ResourceState} from '../lib/diff-state.js'

// One item of the plan, against the site's current state. `removed` only comes from a push that
// mirrors the project (the child theme): every other push leaves site-only items alone.
export type PushChange = {id: string; status: 'changed' | 'created' | 'removed' | 'unchanged'}

export type PushPlanInput = {
  // What this machine last saw of the site (last-seen, or the latest snapshot's after-state).
  // Undefined: no baseline, the outside-edit check falls back to the site's push log
  // (pushLogOverwrites).
  baseline?: ResourceState | undefined
  local: ResourceState
  mirror?: boolean
  overwrite: boolean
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
  const refused = input.overwrite || input.baseline === undefined ? [] : outsideEdits(input.local, input.remote, input.baseline, input.writes)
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

// The items a real push leaves out because the site already holds them as they are in the files
// (#649). A dry run keeps every item: its preview already says which ones are unchanged.
export function splitUnchanged<T>(items: T[], id: (item: T) => string, changes: PushChange[]): {unchanged: number; write: T[]} {
  const unchanged = new Set(changes.filter((change) => change.status === 'unchanged').map((change) => change.id))
  const write = items.filter((item) => !unchanged.has(id(item)))
  return {unchanged: items.length - write.length, write}
}

// A change made on the site outside Loopress (wp-admin, another tool) since the baseline. Flags an
// id only when both hold:
// - the site no longer matches the baseline, and
// - this push would write a different value over it (local differs from the site), so a `pull`
//   that already brought the change into the local files is no reason to stop.
// Only ids present locally count: a push is additive, it never touches a site-only id. And only
// ids the site still has with readable content: pushing over a deletion loses nothing, and a file
// the site lists without its content (too large to send) can't be compared, so it would otherwise
// block every push.
export function outsideEdits(local: ResourceState, remote: ResourceState, baseline: ResourceState, writes?: (id: string) => boolean): string[] {
  return local
    .keys()
    .filter((id) => (writes?.(id) ?? true) && remote.get(id) !== undefined && !sameEntry(remote, baseline, id) && !sameEntry(local, remote, id))
    .toArray()
}

// The resource-level check for a machine with no baseline: the site's push log says the resource
// drifted, and this push would change at least one object.
export function pushLogOverwrites(local: ResourceState, remote: ResourceState, writes?: (id: string) => boolean): boolean {
  return local.keys().some((id) => (writes?.(id) ?? true) && !sameEntry(local, remote, id))
}

function sameEntry(left: ResourceState, right: ResourceState, id: string): boolean {
  return left.has(id) === right.has(id) && isDeepStrictEqual(left.get(id), right.get(id))
}
