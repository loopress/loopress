import {isDeepStrictEqual} from 'node:util'

import {compareStates, isEmptyDiff, type ResourceState, type StateDiff} from './diff-state.js'

// What an `lps <resource> rollback` does, decided before anything is written (rule 6): the changes
// made on the site since the snapshot's push (the drift) and whether they stop it, what the
// restore writes, what it deletes and whether that is confirmed, and the package downgrades it
// refuses. Pure: the caller reads the snapshot, the site and the flags, and applies the plan
// (resourceRollbackCommand). Its own rm counterpart is core/rm-plan.ts: the two share no shape,
// a rollback has a diff to show and an rm has none.

// Accepted by a prompt in a TTY, refused outside one: the flag accepts it.
export type RollbackGate<Flag extends string> = {action: 'confirm'} | {action: 'refuse'; flag: Flag}

export type RollbackPlanInput = {
  // The site's state now.
  current: ResourceState
  // The package versions the restore downgrades (`akismet 5.3 to 5.2`).
  downgrades: string[]
  dryRun: boolean
  // What the snapshot's push left behind (`afterState`), the drift is measured against it.
  expected: ResourceState
  // --force, for a resource whose rollback downgrades packages.
  force: boolean
  interactive: boolean
  // The labels of the two diffs, as rendered.
  labels: {expected: string; snapshot: string}
  // The push mirrors the project: the restore removes everything the snapshot doesn't hold.
  mirror: boolean
  // --overwrite
  overwrite: boolean
  // The items the snapshot's push created, removed by the restore when they are still there.
  removable?: string[] | undefined
  // What the snapshot puts back (`beforeState`).
  restore: ResourceState
  // The snapshot's push did not finish: what it wrote is unknown, so the restore is asked for.
  unfinished?: boolean
  yes: boolean
}

export type RollbackPlan = {
  // What the restore removes, and how that is accepted (undefined: no prompt, --yes or a dry run).
  deletions: RollbackGate<'--yes'> | undefined
  // A downgrade does not undo the database migrations the newer version ran: refused without
  // --force, warned otherwise (a dry run too). Undefined: no downgrade.
  downgrades: undefined | {action: 'refuse' | 'warn'; flag: '--force'; names: string[]}
  // The changes made on the site since the snapshot's push. Undefined: none. An item already back
  // at the snapshot's value (a rollback cut halfway) is none: nothing of it is overwritten.
  drift: StateDiff | undefined
  // The items the restore writes back.
  ids: string[]
  // Present now, not in the snapshot, and kept: the push only creates and updates.
  kept: string[]
  // Nothing to restore: the site already matches the snapshot.
  noop: boolean
  // How a drift is accepted: never silently (--yes does not skip it, only --overwrite does).
  // Undefined: no drift, --overwrite, or a dry run.
  outsideChanges: RollbackGate<'--overwrite'> | undefined
  // What the restore removes.
  remove: string[]
  // From the site now to the snapshot.
  restoreDiff: StateDiff
  // How the restore of a push that did not finish is accepted. Undefined: it finished, there is
  // nothing to restore, `outsideChanges` already asks, --yes, --overwrite, or a dry run.
  unfinishedPush: RollbackGate<'--yes'> | undefined
}

function gate<Flag extends string>(needed: boolean, interactive: boolean, flag: Flag): RollbackGate<Flag> | undefined {
  if (!needed) return undefined
  return interactive ? {action: 'confirm'} : {action: 'refuse', flag}
}

export function planRollback(input: RollbackPlanInput): RollbackPlan {
  const {current, dryRun, interactive} = input
  // Has anything else changed the site since the snapshot's push? Compared to what that push left
  // behind, not to the snapshot: those are expected to differ, that's the point of rolling back.
  const created = new Set(input.removable)
  const removes = (id: string) => input.mirror || created.has(id)
  const driftDiff = compareStates(withRestored(input.expected, input.restore, current, removes), current, {left: input.labels.expected, right: 'current'})
  const drift = isEmptyDiff(driftDiff) ? undefined : driftDiff
  // A rollback over a later change made outside Loopress would silently overwrite it.
  const outsideChanges = gate(drift !== undefined && !dryRun && !input.overwrite, interactive, '--overwrite')

  const restoreDiff = compareStates(current, input.restore, {left: 'current', right: input.labels.snapshot})
  const remove = restoreDiff.removed.filter((id) => removes(id))
  const kept = restoreDiff.removed.filter((id) => !remove.includes(id))
  const deletions = gate(remove.length > 0 && !dryRun && !input.yes, interactive, '--yes')
  const ids = [...restoreDiff.added, ...restoreDiff.changed.map((change) => change.id)]

  const downgrades = input.downgrades.length === 0 ? undefined : {action: dryRun || input.force ? 'warn' as const : 'refuse' as const, flag: '--force' as const, names: input.downgrades}

  const noop = isEmptyDiff(restoreDiff)
  const unfinishedPush = gate(input.unfinished === true && !noop && !dryRun && !input.yes && !input.overwrite && !outsideChanges, interactive, '--yes')

  return {deletions, downgrades, drift, ids, kept, noop, outsideChanges, remove, restoreDiff, unfinishedPush}
}

// `expected`, with the items the restore already put back on the site, and without those it already
// removed.
function withRestored(expected: ResourceState, restore: ResourceState, current: ResourceState, removes: (id: string) => boolean): ResourceState {
  const result = new Map(expected)
  for (const [id, value] of current) if (restore.has(id) && isDeepStrictEqual(value, restore.get(id))) result.set(id, value)
  for (const id of expected.keys()) if (!current.has(id) && !restore.has(id) && removes(id)) result.delete(id)

  return result
}
