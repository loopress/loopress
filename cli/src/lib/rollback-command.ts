import {confirm} from '@inquirer/prompts'
import {Args, Flags, ux} from '@oclif/core'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'

import {pluralize} from '../utils/pluralize.js'
import {resolveResourceDir} from '../utils/resource-dirs.js'
import {LoopressCommand} from './base.js'
import {compareStates, isEmptyDiff, type ResourceState, type StateDiff} from './diff-state.js'
import {guardProductionPush} from './guard-production-push.js'
import {isInteractive} from './interactive.js'
import {errorMessage} from './narrow.js'
import {getResourceStateProvider, type ResourceStateProvider} from './resource-state.js'
import {materializeSnapshot} from './rollback-materialize.js'
import {clearSiteSnapshots, listSnapshotsWithSite, readSnapshotWithSite} from './site-snapshots.js'
import {clearSnapshots, recordToState, type Snapshot, type SnapshotSummary} from './snapshot-store.js'
import {type WpClient} from './wp-client.js'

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
}

function summarize(diff: StateDiff): {added: string[]; changed: string[]; removed: string[]} {
  return {added: diff.added, changed: diff.changed.map((change) => change.id), removed: diff.removed}
}

function indentPatch(patch: string): string {
  return patch
    .split('\n')
    .map((line) => (line === '' ? line : `    ${line}`))
    .join('\n')
    .trimEnd()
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
// `command` is the CLI topic when it isn't the resource key (e.g. `theme style` for theme-style).
// A resource whose push can't take the snapshot back as a directory of files (pages push by
// slug, the child theme in one PUT) passes `restore`, which writes `ids` (the snapshot's
// `beforeState` entries to restore, every one when `mirror`) itself. `mirror`: the push mirrors
// the project, so restoring also removes what the snapshot doesn't have. `provider` overrides
// the RESOURCE_STATE_PROVIDERS lookup.
// `current` is the state read for the drift check, `force` the `--force` flag of a resource with
// `downgrades`, `remove` the items present now that the restore removes (see `removable`).
export type RollbackRestore = (context: {current: ResourceState; environment: {type?: string}; force: boolean; ids: string[]; log: (message: string) => void; remove?: string[]; snapshot: Snapshot; warn: (message: string) => void; wp: WpClient}) => Promise<void>

// The versions a restore would downgrade (`akismet 5.3 to 5.2`), for a resource whose rollback
// installs packages. A downgrade replaces files only, it does not undo the database migrations
// the newer version ran: the rollback warns, in --dry-run too, and needs --force.
export type RollbackDowngrades = (context: {current: ResourceState; snapshot: Snapshot}) => string[]

export function resourceRollbackCommand(
  resource: string,
  options: {
    command?: string
    description: string
    downgrades?: RollbackDowngrades
    mirror?: boolean
    pathNoun: string
    provider?: ResourceStateProvider
    // The items the original push created, which `restore` removes (passed as `remove`) when they are still there.
    removable?: (snapshot: Snapshot) => string[]
    restore?: RollbackRestore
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

      let snapshot
      try {
        snapshot = await readSnapshotWithSite(this.siteSnapshots, rootDir, resource, this.siteConfig.name, flags.to)
      } catch (error) {
        // snapshot-store names the command after the snapshot resource (`theme-style`).
        this.error(errorMessage(error).split(`lps ${resource} `).join(`lps ${command} `))
      }

      await guardProductionPush({
        dryRun: this.dryRun,
        error: (message) => this.error(message),
        siteConfig: this.siteConfig,
        verb: 'Roll back',
        yes: this.yes,
      })

      this.log(`Rolling back ${provider.title} on ${this.siteConfig.url} to the snapshot from ${snapshot.createdAt} (${snapshot.id})`)

      const warn = (message: string) => {
        this.warn(message)
      }

      const currentState = await provider.remote(this.wp, warn, dir)
      // Set once a confirmation prompt was shown: the plan is then re-checked against the site.
      let prompted = false

      // Has anything else changed the environment since the original push? Compare its current
      // state against what that push expected to leave behind (`afterState`), not against the
      // snapshot we're about to restore (`beforeState`), those are expected to differ, that's
      // the whole point of rolling back.
      const drift = compareStates(recordToState(snapshot.afterState), currentState, {
        left: `expected (right after the ${snapshot.createdAt} push)`,
        right: 'current',
      })

      const driftSummary = isEmptyDiff(drift) ? undefined : summarize(drift)
      if (driftSummary) {
        this.renderDiff(`${provider.title} has changed on ${this.siteConfig.url} since that push:`, drift)
        prompted = (await this.confirmOutsideChanges()) || prompted
      }

      const restoreState = recordToState(snapshot.beforeState)
      const restoreDiff = compareStates(currentState, restoreState, {left: 'current', right: `snapshot ${snapshot.id}`})

      if (isEmptyDiff(restoreDiff)) {
        this.log('Nothing to restore, the environment already matches this snapshot.')
        return {drift: driftSummary, id: snapshot.id, restored: summarize(restoreDiff), status: 'no-op'}
      }

      this.renderDiff(`This would restore ${provider.title} to:`, restoreDiff)

      const remove = this.planRemovals(snapshot, restoreDiff.removed)
      // What the rollback deletes (planRemovals listed it): confirmed before any write.
      if (remove.length > 0) prompted = (await this.confirmDeletions(remove)) || prompted

      if (prompted) await this.ensureUnchanged(currentState, () => provider.remote(this.wp, warn, dir))

      const force = (flags as {force?: boolean}).force === true
      this.guardDowngrades(options.downgrades?.({current: currentState, snapshot}) ?? [], force)

      if (this.dryRun) {
        return {drift: driftSummary, id: snapshot.id, restored: summarize(restoreDiff), status: 'dry-run'}
      }

      // Only the items that actually need restoring, not the whole snapshot: an item already
      // matching `beforeState` needs no push, and re-pushing it anyway would put every other
      // item this resource ever had at push time (however unrelated to what actually drifted)
      // through the delegated push's own validation, where a single unrelated failure would
      // fail the whole rollback.
      const idsToRestore = new Set([...restoreDiff.added, ...restoreDiff.changed.map((change) => change.id)])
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
        this.log(`Rolled back ${provider.title} to the snapshot from ${snapshot.createdAt}.`)
        return {drift: driftSummary, id: snapshot.id, restored: summarize(restoreDiff), status: 'success'}
      }

      const stateToRestore = Object.fromEntries(Object.entries(snapshot.beforeState).filter(([id]) => idsToRestore.has(id)))

      const tmpDir = await mkdtemp(join(tmpdir(), `loopress-rollback-${resource}-`))
      try {
        await materializeSnapshot(resource, stateToRestore, tmpDir)
        // tmpDir is positional (the same [PATH] arg every resource push command takes, see e.g.
        // commands/snippet/push.ts's `static args`), not a --path flag. --env/--yes: the
        // production guard and the drift confirmation above already covered what the delegated
        // push's own guard would ask again, same reasoning as the top-level `lps push`
        // delegating to each resource's push command in commands/push.ts. --overwrite: the drift
        // check above is the same question as the push's outside-edit check, already answered.
        await this.config.runCommand(`${command.replaceAll(' ', ':')}:push`, [
          tmpDir,
          '--env',
          this.siteConfig.name,
          '--yes',
          '--overwrite',
<<<<<<< Updated upstream
          ])
=======
          // api and hook pushes mirror the repo by default: this temp dir only holds the files to
          // restore, so pruning would delete every other file on the site.
          ...(resource === 'route' || resource === 'hook' ? ['--no-prune'] : []),
        ])
>>>>>>> Stashed changes
      } finally {
        // A cleanup failure here must never hide a real error from the push above: warn about
        // it and let the original error (if any) keep propagating instead of being replaced.
        await rm(tmpDir, {force: true, recursive: true}).catch((error: unknown) => {
          this.warn(`Could not remove the temporary directory "${tmpDir}": ${errorMessage(error)}`)
        })
      }

      this.log(`Rolled back ${provider.title} to the snapshot from ${snapshot.createdAt}.`)
      return {drift: driftSummary, id: snapshot.id, restored: summarize(restoreDiff), status: 'success'}
    }

    // Returns true when a prompt was shown.
    private async confirmDeletions(remove: string[]): Promise<boolean> {
      if (this.dryRun || this.yes) return false

      if (!isInteractive()) {
        this.error(`This rollback deletes ${pluralize(remove.length, 'item')} from ${this.siteConfig.url} (${remove.join(', ')}). Re-run with --yes to confirm, or with --dry-run to only list them.`)
      }

      const proceed = await confirm({default: false, message: `Delete ${pluralize(remove.length, 'item')} from ${this.siteConfig.url} (${remove.join(', ')})?`})
      if (!proceed) this.error('Aborted.')
      return true
    }

    // The outside change check: `--overwrite` skips it, `--yes` does not (it only skips prompts).
    // Returns true when a prompt was shown.
    private async confirmOutsideChanges(): Promise<boolean> {
      if (this.dryRun || this.overwrite) return false

      if (!isInteractive()) {
        this.error('The environment has changed outside Loopress since this snapshot was taken. Re-run with --overwrite to roll back anyway (overwriting those later changes).')
      }

      const proceed = await confirm({
        default: false,
        message: 'The environment has changed outside Loopress since this snapshot was taken. Roll back anyway, overwriting those later changes?',
      })
      if (!proceed) this.error('Aborted.')
      return true
    }

    // What a mirroring rollback deletes (what the push added, see `mirror`) was listed by
    // planRemovals: a TTY confirms it, --yes skips the prompt, a dry run only lists.
    // A prompt can wait for minutes: refuse to apply a plan built on a state that moved meanwhile.
    private async ensureUnchanged(planned: ResourceState, read: () => Promise<ResourceState>): Promise<void> {
      const latest = await read()
      if (!isEmptyDiff(compareStates(planned, latest, {left: 'planned', right: 'now'}))) {
        this.error('The environment changed while waiting for confirmation. Nothing was rolled back, re-run the rollback.')
      }
    }

    private guardDowngrades(downgrades: string[], force: boolean): void {
      if (downgrades.length === 0) return
      const message =
        `This rollback downgrades ${downgrades.join(', ')}. A downgrade only replaces files, it does not undo ` +
        'database migrations the newer version ran, which can break the site.'
      if (!force && !this.dryRun) this.error(`${message} Re-run with --force to roll back anyway.`)
      this.warn(message)
    }

    // `<resource> push` only creates and updates, it never deletes (see each resource's own
    // push command, e.g. option push's "upsert only, never deletes an untracked option"): an
    // item present now but absent from the snapshot stays present after "restoring" it, unless
    // the resource is `removable` and the original push created it. Returns those to remove.
    private planRemovals(snapshot: Snapshot, removed: string[]): string[] {
      const created = new Set(options.removable?.(snapshot))
      // A mirroring rollback removes everything the snapshot doesn't hold.
      const remove = removed.filter((id) => options.mirror === true || created.has(id))
      const kept = removed.filter((id) => !remove.includes(id))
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

      return remove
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
        this.log(`  ${snapshot.id}  ${snapshot.createdAt}`)
      }
    }
  }

  return ResourceRollback
}
