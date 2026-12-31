import {confirm} from '@inquirer/prompts'
import {Args, Flags, ux} from '@oclif/core'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import type {WpClient} from '../adapters/wordpress/wp-client.js'

import {resolveResourceDir} from '../adapters/files/resource-dirs.js'
import {isInteractive} from '../adapters/prompts/interactive.js'
import {readLastSeen, writeLastSeen} from '../adapters/state/last-seen.js'
import {clearSiteSnapshots, listSnapshotsWithSite, readSnapshotWithSite} from '../adapters/state/site-snapshots.js'
import {clearSnapshots, recordToState, type Snapshot, type SnapshotSummary, stateToRecord} from '../adapters/state/snapshot-store.js'
import {errorMessage} from '../utils/narrow.js'
import {pluralize} from '../utils/pluralize.js'
import {LoopressCommand} from './base.js'
import {indentPatch, type ResourceState, type StateDiff} from './diff-state.js'
import {guardProductionPush} from './guard-production-push.js'
import {getResourceStateProvider, type ResourceStateProvider} from './resource-state.js'
import {materializeSnapshot} from './rollback-materialize.js'
import {planRollback, type RollbackPlan} from './rollback-plan.js'
import {asSiteSpells, isUnfinished, unfinishedTarget} from './unfinished-push.js'

const c = ux.colorize

export type RollbackResult = {
  // `--clear`: how many snapshots were deleted here and on the site (undefined: the site cannot store any).
  cleared?: {local: number; site: number | undefined}
  // Present only when the environment's current state didn't match what the original push
  // expected to leave behind, i.e. something else touched it since. Surfaced in the structured
  // (--json/MCP) result too, not just the human-readable log, so a caller reviewing a preview
  // (the MCP confirmToken handshake's first call) can actually see it before confirming.
  drift?: undefined | {added: string[]; changed: string[]; removed: string[]}
  id?: string
  restored?: {added: string[]; changed: string[]; removed: string[]}
  snapshots?: SnapshotSummary[]
  status: 'cleared' | 'dry-run' | 'listed' | 'no-op' | 'success'
  // The push of that snapshot did not finish: `restored` is what differs from before it.
  unfinished?: true
}

function summarize(diff: StateDiff): {added: string[]; changed: string[]; removed: string[]} {
  return {added: diff.added, changed: diff.changed.map((change) => change.id), removed: diff.removed}
}

// Builds the `lps <resource> rollback` command for one resource-state-backed resource (the 9
// listed in resource-state.ts's RESOURCE_STATE_PROVIDERS). `lps <resource> push` writes a
// snapshot of the environment's state right before every real push (see snapshot-store.ts);
// this command restores one: by default the most recent, or `--to <id>` for an older one.
//
// A rollback is only safe when nothing else touched the environment between the original push
// and now, otherwise it silently overwrites a legitimate later change. So before restoring
// anything, this runs the equivalent of `lps <resource> diff` between the environment's current
// state and the state the original push expected to leave behind, and requires explicit
// confirmation (a prompt, or `--overwrite`) when they differ.
// A push that did not finish (killed, or the site could not be read after it) left the snapshot saved
// before its first write (snapshot-store.ts, `unfinished`). What it had time to write is unknown:
// the rollback shows what differs from before it and asks, and treats a value the push was not
// writing as a possible outside change. A rollback that did not finish is gone on with.
// `command` is the CLI topic when it isn't the resource key (e.g. `theme style` for theme-style).
// A resource whose push can't take the snapshot back as a directory of files (pages push by
// slug, the child theme in one PUT) passes `restore`, which writes `ids` (the snapshot's
// `beforeState` entries to restore, every one when `mirror`) itself. `mirror`: the push mirrors
// the project, so restoring also removes what the snapshot doesn't have. `provider` overrides
// the RESOURCE_STATE_PROVIDERS lookup.
// `current` is the state read for the outside change check, `force` the `--force` flag of a resource with
// `downgrades`, `remove` the items present now that the restore removes (see `removable`).
export type RollbackRestore = (context: {current: ResourceState; environment: {type?: string}; force: boolean; ids: string[]; log: (message: string) => void; remove?: string[]; snapshot: Snapshot; warn: (message: string) => void; wp: WpClient}) => Promise<void>

type SavedSnapshot = Snapshot & {id: string}

// A finished snapshot as it is, the two states of an unfinished one as the site now tells them.
function resolveUnfinished(saved: SavedSnapshot, current: ResourceState, removes: (id: string) => boolean, matchSite: ResourceStateProvider['matchSite']): SavedSnapshot {
  if (!isUnfinished(saved)) return saved
  const snapshot = asSiteSpells(saved, current, matchSite)
  const {afterState, beforeState} = unfinishedTarget(snapshot, current, removes)
  return {...snapshot, afterState: stateToRecord(afterState), beforeState: stateToRecord(beforeState)}
}

function expectedLabel({createdAt}: SavedSnapshot, unfinished: boolean): string {
  return unfinished ? `before or by the ${createdAt} push` : `expected (right after the ${createdAt} push)`
}

function driftHeading(title: string, url: string, unfinished: boolean): string {
  return unfinished ? `Neither what ${title} held on ${url} before that push nor what it was writing:` : `${title} has changed on ${url} since that push:`
}

// The versions a restore would downgrade (`akismet 5.3 to 5.2`), for a resource whose rollback
// installs packages. A downgrade replaces files only, it does not undo the database migrations
// the newer version ran: the rollback warns, in --dry-run too, and needs --force.
export type RollbackDowngrades = (context: {current: ResourceState; snapshot: Snapshot}) => string[]

// The last-seen value of an item this machine never saw as the site holds it: no item reads as this.
const UNSEEN = {unseen: true}

// What this machine saw itself before the rollback: a pruning push deletes without asking what the
// record holds. The latest snapshot stands in when there is no record.
// The record a rollback writes becomes newer than that snapshot, so the next push compares with it
// alone. An item a newer push left in another version than this machine saw is recorded as unseen:
// the next push stops on it, whichever version the site holds, or if it was deleted there.
function seenBefore(lastSeen: Awaited<ReturnType<typeof readLastSeen>>, latest: Snapshot): ResourceState {
  const pushed = recordToState(latest.afterState)
  const seen = new Map(lastSeen?.state ?? pushed)
  if (!lastSeen || latest.createdAt <= lastSeen.updatedAt) return seen
  for (const id of seen.keys()) if (!pushed.has(id)) seen.delete(id)
  for (const [id, value] of pushed) if (!isDeepStrictEqual(value, seen.get(id))) seen.set(id, UNSEEN)
  return seen
}

export function resourceRollbackCommand(
  resource: string,
  options: {
    command?: string
    description: string
    downgrades?: RollbackDowngrades
    // Rewrites what the snapshot's push left behind where the site differs from it without an
    // outside change (apps: files a cut push or rollback was still sending).
    matchExpected?: (expected: ResourceState, current: ResourceState) => ResourceState
    mirror?: boolean
    pathNoun: string
    provider?: ResourceStateProvider
    // The items the original push created, which `restore` removes (passed as `remove`) when they are still there.
    removable?: (snapshot: Snapshot) => string[]
    restore?: RollbackRestore
    // See LoopressCommand.skipsBrokenChildTheme.
    skipsBrokenChildTheme?: boolean
  },
): typeof LoopressCommand {
  const command = options.command ?? resource
  class ResourceRollback extends LoopressCommand {
    static override args = {
      path: Args.string({description: `Path to ${options.pathNoun} (overrides project config)`}),
    }

    static override description = options.description
    static override enableJsonFlag = true
    static override examples = [
      `$ lps ${command} rollback`,
      `$ lps ${command} rollback --list`,
      `$ lps ${command} rollback --to 1732000000000`,
      `$ lps ${command} rollback --dry-run`,
      `$ lps ${command} rollback --clear`,
    ]

    static override flags = {
      ...LoopressCommand.dryRunFlag,
      ...LoopressCommand.yesFlag,
      overwrite: Flags.boolean({description: 'Roll back even over changes made on the site outside Loopress since that push, which the rollback otherwise refuses, naming them'}),
      clear: Flags.boolean({description: 'Delete the snapshots of this resource, on this machine and on the site, instead of rolling back'}),
      list: Flags.boolean({description: 'List available snapshots instead of rolling back'}),
      to: Flags.string({description: 'Roll back to this snapshot id instead of the most recent one'}),
      ...(options.downgrades && {
        force: Flags.boolean({default: false, description: 'Roll back even when it downgrades a package (database migrations are not undone)'}),
      }),
    }

    static override skipsBrokenChildTheme = options.skipsBrokenChildTheme === true

    async run(): Promise<RollbackResult> {
      const {args, flags} = await this.parse(ResourceRollback)
      const provider = options.provider ?? getResourceStateProvider(resource)
      const rootDir = resolve(process.cwd(), this.rootDir)

      if (flags.clear) {
        const local = await clearSnapshots(rootDir, resource, this.siteConfig.name)
        const site = await clearSiteSnapshots(this.siteSnapshots, resource)
        const onSite = site === undefined ? '' : ` and ${site} on ${this.siteConfig.url}`
        this.log(`Deleted ${local} snapshot(s) on this machine${onSite}.`)
        return {cleared: {local, site}, snapshots: [], status: 'cleared'}
      }

      if (flags.list) {
        const snapshots = await listSnapshotsWithSite(this.siteSnapshots, rootDir, resource, this.siteConfig.name)
        this.renderList(snapshots)
        return {snapshots, status: 'listed'}
      }

      const dir = resolveResourceDir(provider.dirKind, this.localConfig, args.path)

      const {resumed, snapshot: saved} = await this.readTarget(rootDir, flags.to)

      await guardProductionPush({
        dryRun: this.dryRun,
        error: (message) => this.error(message),
        siteConfig: this.siteConfig,
        verb: 'Roll back',
        yes: this.yes,
      })

      this.announce(provider, saved, resumed)

      const warn = (message: string) => {
        this.warn(message)
      }

      // With the snapshot's own items: an option whose file is gone would read as deleted on the site.
      const ids = Object.keys({...saved.beforeState, ...saved.afterState, ...saved.unfinished?.planned})
      // A snapshot saved before payloads existed: what the files say today stands in.
      const payload = saved.payload ?? (await provider.snapshotPayload?.(dir, ids))
      const readCurrent = async () => provider.remote(this.wp, warn, dir, ids, payload)
      const currentState = await readCurrent()
      const force = (flags as {force?: boolean}).force === true
      const removable = options.removable?.(saved)
      const unfinished = saved.unfinished !== undefined
      const snapshot = resolveUnfinished(saved, currentState, (id) => options.mirror === true || removable?.includes(id) === true, provider.matchSite)
      // A snapshot of an older version can hold what the site's state no longer reads.
      const savedState = (record: Snapshot['beforeState']) => provider.readSaved?.(recordToState(record)) ?? recordToState(record)
      // What a rollback cut halfway had read is what it was already told to overwrite.
      const expected = savedState({...snapshot.afterState, ...resumed?.beforeState})
      const plan = planRollback({
        current: currentState,
        downgrades: options.downgrades?.({current: currentState, snapshot}) ?? [],
        dryRun: this.dryRun,
        expected: options.matchExpected?.(expected, currentState) ?? expected,
        force,
        interactive: isInteractive(),
        labels: {expected: expectedLabel(snapshot, unfinished), snapshot: `snapshot ${snapshot.id}`},
        mirror: options.mirror === true,
        overwrite: this.overwrite,
        removable,
        restore: savedState(snapshot.beforeState),
        unfinished,
        yes: this.yes,
      })
      // Set once a confirmation prompt was shown: the plan is then re-checked against the site.
      let prompted = false

      const driftSummary = plan.drift ? summarize(plan.drift) : undefined
      if (plan.drift) {
        this.renderDiff(driftHeading(provider.title, this.siteConfig.url, unfinished), plan.drift)
        prompted = (await this.confirmOutsideChanges(plan.outsideChanges, unfinished)) || prompted
      }

      const {restoreDiff} = plan
      const base = {drift: driftSummary, id: snapshot.id, ...(unfinished && {unfinished: true as const})}
      if (plan.noop) {
        this.log('Nothing to restore, the environment already matches this snapshot.')
        if (unfinished) await this.hintPrevious(snapshot.id)
        return {...base, restored: summarize(restoreDiff), status: 'no-op'}
      }

      this.renderDiff(`This would restore ${provider.title} to:`, restoreDiff)
      prompted = (await this.confirmUnfinishedPush(plan.unfinishedPush)) || prompted

      const {remove} = plan
      this.renderRemovals(remove, plan.kept)
      // What the rollback does, not what it would take to match the snapshot: an item the
      // restore keeps (an additive push, see renderRemovals) is not reported as removed.
      const restored = {...summarize(restoreDiff), removed: remove}
      // What the rollback deletes: confirmed before any write.
      prompted = (await this.confirmDeletions(plan.deletions, remove)) || prompted

      if (prompted) await this.ensureUnchanged(currentState, readCurrent)

      this.guardDowngrades(plan.downgrades)

      if (this.dryRun) {
        return {...base, restored, status: 'dry-run'}
      }

      // Only the items that actually need restoring, not the whole snapshot: an item already
      // matching `beforeState` needs no push, and re-pushing it anyway would put every other
      // item this resource ever had at push time (however unrelated to what actually drifted)
      // through the delegated push's own validation, where a single unrelated failure would
      // fail the whole rollback.
      const idsToRestore = new Set(plan.ids)
      if (options.restore) {
        await options.restore({
          current: currentState,
          environment: this.siteConfig,
          force,
          ids: options.mirror ? Object.keys(snapshot.beforeState) : [...idsToRestore],
          log: (message) => {
            this.log(message)
          },
          remove,
          snapshot,
          warn,
          wp: this.wp,
        })
        await this.recordRestored(provider, snapshot, {ids: plan.ids, remove})
        this.log(`Rolled back ${provider.title} to the snapshot from ${snapshot.createdAt}.`)
        return {...base, restored, status: 'success'}
      }

      const stateToRestore = Object.fromEntries(Object.entries(snapshot.beforeState).filter(([id]) => idsToRestore.has(id)))

      const tmpDir = await mkdtemp(join(tmpdir(), `loopress-rollback-${resource}-`))
      try {
        await materializeSnapshot(resource, stateToRestore, tmpDir, payload)
        // tmpDir is positional (the same [PATH] arg every resource push command takes, see e.g.
        // commands/snippet/push.ts's `static args`), not a --path flag. --env/--yes: the
        // production guard and the drift confirmation above already covered what the delegated
        // push's own guard would ask again, same reasoning as the top-level `lps push`
        // delegating to each resource's push command in commands/push.ts. --overwrite: the drift
        // check above is the same question as the push's outside-edit check, already answered.
        // Its progress goes to stderr under --json: stdout holds only this rollback's JSON.
        await this.runStep(`${command.replaceAll(' ', ':')}:push`, [tmpDir, '--env', this.siteConfig.name, '--yes', '--overwrite', '--rollback-of', snapshot.id])
      } finally {
        // A cleanup failure here must never hide a real error from the push above: warn about
        // it and let the original error (if any) keep propagating instead of being replaced.
        await rm(tmpDir, {force: true, recursive: true}).catch((error: unknown) => {
          this.warn(`Could not remove the temporary directory "${tmpDir}": ${errorMessage(error)}`)
        })
      }

      this.log(`Rolled back ${provider.title} to the snapshot from ${snapshot.createdAt}.`)
      return {...base, restored, status: 'success'}
    }

    private announce(provider: ResourceStateProvider, snapshot: SavedSnapshot, resumed: SavedSnapshot | undefined): void {
      this.log(`Rolling back ${provider.title} on ${this.siteConfig.url} to the snapshot from ${snapshot.createdAt} (${snapshot.id})`)
      if (resumed) this.log(`The rollback of ${resumed.createdAt} did not finish, going on with it. To undo it instead: \`lps ${command} rollback --to ${resumed.id}\`.`)
      if (snapshot.unfinished) this.log(`The push of ${snapshot.createdAt} did not finish: what it had time to write is unknown, so everything that differs from before it is shown.`)
    }

    // Returns true when a prompt was shown.
    private async confirmDeletions(gate: RollbackPlan['deletions'], remove: string[]): Promise<boolean> {
      if (!gate) return false

      if (gate.action === 'refuse') {
        this.error(`This rollback deletes ${pluralize(remove.length, 'item')} from ${this.siteConfig.url} (${remove.join(', ')}). Re-run with --yes to confirm, or with --dry-run to only list them.`)
      }

      const proceed = await confirm({default: false, message: `Delete ${pluralize(remove.length, 'item')} from ${this.siteConfig.url} (${remove.join(', ')})?`})
      if (!proceed) this.error('Aborted.')
      return true
    }

    // The outside change check: `--overwrite` skips it, `--yes` does not (it only skips prompts).
    // Returns true when a prompt was shown.
    // `unfinished`: the push was cut, so a value it was not writing is only possibly an outside change.
    private async confirmOutsideChanges(gate: RollbackPlan['outsideChanges'], unfinished: boolean): Promise<boolean> {
      if (!gate) return false

      const cut = 'That push did not finish, and these values may come from it or from a change made on the site since.'
      if (gate.action === 'refuse') {
        if (unfinished) this.error(`${cut} Re-run with --overwrite to roll back anyway (overwriting them).`)
        this.error('The environment has changed outside Loopress since this snapshot was taken. Re-run with --overwrite to roll back anyway (overwriting those later changes).')
      }

      const proceed = await confirm({
        default: false,
        message: unfinished
          ? `${cut} Roll back anyway, overwriting them?`
          : 'The environment has changed outside Loopress since this snapshot was taken. Roll back anyway, overwriting those later changes?',
      })
      if (!proceed) this.error('Aborted.')
      return true
    }

    // A push that did not finish: what it wrote was just shown, the user says whether to undo it.
    // Returns true when a prompt was shown.
    private async confirmUnfinishedPush(gate: RollbackPlan['unfinishedPush']): Promise<boolean> {
      if (!gate) return false
      if (gate.action === 'refuse') this.error('That push did not finish. Check what this rollback restores above, then re-run with --yes to confirm.')
      if (!(await confirm({default: false, message: 'That push did not finish. Restore what is shown above?'}))) this.error('Aborted.')
      return true
    }

    // What a mirroring rollback deletes (what the push added, see `mirror`) was listed by
    // planRemovals: a TTY confirms it, --yes skips the prompt, a dry run only lists.
    // A prompt can wait for minutes: refuse to apply a plan built on a state that moved meanwhile.
    private async ensureUnchanged(planned: ResourceState, read: () => Promise<ResourceState>): Promise<void> {
      const latest = await read()
      if (!isDeepStrictEqual(planned, latest)) {
        this.error('The environment changed while waiting for confirmation. Nothing was rolled back, re-run the rollback.')
      }
    }

    private guardDowngrades(downgrades: RollbackPlan['downgrades']): void {
      if (!downgrades) return
      const message =
        `This rollback downgrades ${downgrades.names.join(', ')}. A downgrade only replaces files, it does not undo ` +
        'database migrations the newer version ran, which can break the site.'
      if (downgrades.action === 'refuse') this.error(`${message} Re-run with --force to roll back anyway.`)
      this.warn(message)
    }

    // A push cut before it changed anything: the last one that did is one snapshot further.
    private async hintPrevious(id: string): Promise<void> {
      const snapshots = await listSnapshotsWithSite(this.siteSnapshots, resolve(process.cwd(), this.rootDir), resource, this.siteConfig.name)
      const previous = snapshots.find((snapshot) => Number(snapshot.id) < Number(id))
      if (previous) this.log(`That push changed nothing on the site. To undo the one before it: \`lps ${command} rollback --to ${previous.id}\`.`)
    }

    // The snapshot to restore: `to`, else the latest one. When that is a rollback cut halfway
    // (`resumed`), the snapshot it was restoring.
    private async readTarget(rootDir: string, to: string | undefined): Promise<{resumed?: SavedSnapshot; snapshot: SavedSnapshot}> {
      const read = async (id: string | undefined) => readSnapshotWithSite(this.siteSnapshots, rootDir, resource, this.siteConfig.name, id, {ofLastPush: true})
      try {
        const snapshot = await read(to)
        const target = to === undefined ? snapshot.unfinished?.rollbackOf : undefined
        return target === undefined ? {snapshot} : {resumed: snapshot, snapshot: await read(target)}
      } catch (error) {
        // snapshot-store names the command after the snapshot resource (`theme-style`).
        this.error(errorMessage(error).split(`lps ${resource} `).join(`lps ${command} `))
      }
    }

    // A `restore` writes to the site without a push: moves the outside-edit check's baseline with
    // it, or the next push would take what the rollback changed or removed for an outside change.
    // Only for those items: the others keep the baseline the check would have used, so an edit
    // made on one of them outside Loopress is still seen.
    private async recordRestored(provider: ResourceStateProvider, snapshot: Snapshot, done: {ids: string[]; remove: string[]}): Promise<void> {
      // Only the resources a push guards: the others bring their own provider.
      if (options.provider !== undefined) return
      try {
        const rootDir = resolve(process.cwd(), this.rootDir)
        const lastSeen = await readLastSeen(rootDir, provider.resource, this.siteConfig.name)
        const latest = await readSnapshotWithSite(this.siteSnapshots, rootDir, provider.resource, this.siteConfig.name)
        const previous = seenBefore(lastSeen, latest)
        const key = (id: string) => provider.lastSeenKey?.(id) ?? id
        const state = new Map(previous)
        const keys = new Set(lastSeen?.keys ?? previous.keys().map((id) => key(id)))
        for (const id of done.remove) {
          state.delete(id)
          // The next pull then deletes the local file, which a push would send back.
          keys.add(key(id))
        }

        for (const id of done.ids) {
          state.set(id, snapshot.beforeState[id])
          keys.add(key(id))
        }

        await writeLastSeen(rootDir, provider.resource, this.siteConfig.name, {keys, state})
      } catch (error) {
        this.warn(`Could not save the state of this rollback: ${errorMessage(error)}`)
      }
    }

    private renderDiff(heading: string, diff: StateDiff): void {
      if (this.jsonEnabled()) return

      this.log(c('bold', heading))
      for (const id of diff.added) this.log(c('green', `  + ${id}`))
      for (const id of diff.removed) this.log(c('red', `  - ${id}`))
      for (const change of diff.changed) {
        this.log(c('yellow', `  ~ ${change.id}`))
        this.log(indentPatch(change.patch))
      }
    }

    private renderList(snapshots: SnapshotSummary[]): void {
      if (this.jsonEnabled()) return

      if (snapshots.length === 0) {
        this.log(
          `No snapshots found for "${resource}" on "${this.siteConfig.name}". A snapshot is written automatically by \`lps ${command} push\`.`,
        )
        return
      }

      this.log(`Snapshots for "${resource}" on "${this.siteConfig.name}" (most recent first):`)
      for (const snapshot of snapshots) {
        this.log(`  ${snapshot.id}  ${snapshot.createdAt}${snapshot.unfinished ? '  (push did not finish)' : ''}`)
      }
    }

    // `<resource> push` only creates and updates, it never deletes (see each resource's own
    // push command, e.g. option push's "upsert only, never deletes an untracked option"): an
    // item present now but absent from the snapshot stays present after "restoring" it, unless
    // the resource is `removable` and the original push created it (core/rollback-plan.ts).
    private renderRemovals(remove: string[], kept: string[]): void {
      if (remove.length > 0) {
        const what = options.mirror ? 'what is not in the snapshot' : 'what that push created'
        this.log(`${this.dryRun ? 'Would remove' : 'Removes'} ${what}: ${remove.join(', ')}`)
      }

      if (kept.length > 0 && !options.mirror) {
        this.warn(
          `${pluralize(kept.length, 'item')} present now but not in this snapshot will NOT be removed ` +
            `(${kept.join(', ')}): restoring only creates and updates, the same as \`lps ${command} push\`. Remove ${kept.length === 1 ? 'it' : 'them'} by hand if that's part of undoing the original push.`,
        )
      }
    }
  }

  return ResourceRollback
}
