import {isDeepStrictEqual} from 'node:util'

import type {ResourceState} from './diff-state.js'

import {recordToState, type Snapshot, stateToRecord, type Unfinished} from '../adapters/state/snapshot-store.js'

// How to read a snapshot whose push did not finish (snapshot-store.ts, `unfinished`): it holds the
// state before the first write and what the push meant to write, never what landed. Pure: the site's
// current state tells the rest.

type UnfinishedSnapshot = Pick<Snapshot, 'beforeState'> & {unfinished: Unfinished}

export function isUnfinished<T extends Snapshot>(snapshot: T): snapshot is T & {unfinished: Unfinished} {
  return snapshot.unfinished !== undefined
}

// The snapshot with its planned values spelled as the site reports them (`matchSite`): an option
// written with autoload "no" reads back as "off".
export function asSiteSpells<T extends Snapshot>(snapshot: T, current: ResourceState, matchSite: ((local: ResourceState, remote: ResourceState) => ResourceState) | undefined): T {
  if (!matchSite || !isUnfinished(snapshot)) return snapshot
  const planned = stateToRecord(matchSite(recordToState(snapshot.unfinished.planned), current))
  return {...snapshot, unfinished: {...snapshot.unfinished, planned}}
}

// The items the site holds exactly as the push was writing them: its own writes, not someone else's.
export function landedWrites({unfinished}: UnfinishedSnapshot, current: ResourceState): ResourceState {
  return new Map(Object.entries(unfinished.planned).filter(([id, value]) => current.has(id) && isDeepStrictEqual(current.get(id), value)))
}

// What the site would hold now had nobody but that push written to it: the baseline the next push
// checks outside changes against.
export function expectedAfterCut(snapshot: UnfinishedSnapshot, current: ResourceState): ResourceState {
  const expected = new Map([...Object.entries(snapshot.beforeState), ...landedWrites(snapshot, current)])
  const {planned, writes = []} = snapshot.unfinished
  // An item the push was deleting, gone since.
  for (const id of writes) if (!Object.hasOwn(planned, id) && !current.has(id)) expected.delete(id)
  return expected
}

// The two states a rollback of that push works with. `beforeState`: what it puts back, the items the
// push was writing as they were, everything else as the site has it now. `afterState`: what Loopress
// can have left there, so any other value is a change this rollback cannot tell from an outside one.
// `removes`: whether the rollback deletes an item the snapshot does not hold. One it keeps is not
// overwritten, so there is nothing to check about it.
export function unfinishedTarget(snapshot: UnfinishedSnapshot, current: ResourceState, removes: (id: string) => boolean): {afterState: ResourceState; beforeState: ResourceState} {
  const writes = snapshot.unfinished.writes && new Set(snapshot.unfinished.writes)
  const landed = landedWrites(snapshot, current)
  const before = new Map(Object.entries(snapshot.beforeState))
  const beforeState: ResourceState = new Map()
  const afterState: ResourceState = new Map()
  for (const id of new Set([...before.keys(), ...current.keys()])) {
    const kept = !before.has(id) && !removes(id)
    // Kept: created since, the rollback leaves it in place. Otherwise, not that push's item.
    const source = kept || (writes?.has(id) ?? true) ? before : current
    copy(id, source, beforeState)
    if (kept || source === current) copy(id, current, afterState)
    // One gone from the site: putting it back overwrites nothing.
    else if (current.has(id)) copy(id, landed.has(id) ? landed : before, afterState)
  }

  return {afterState, beforeState}
}

function copy(id: string, from: ResourceState, to: ResourceState): void {
  if (from.has(id)) to.set(id, from.get(id))
}
