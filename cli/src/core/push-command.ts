import {confirm} from '@inquirer/prompts'
import {Flags} from '@oclif/core'
import {spawnSync} from 'cross-spawn'
import {Listr} from 'listr2'
import {resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import type {EnvironmentConfig} from '../types/config.js'
import type {ResourceState} from './diff-state.js'
import type {ResourceStateProvider} from './resource-state.js'

import {sendCloudReport, willReport} from '../adapters/cloud/cloud.js'
import {hasExclusions, heldBackPaths, withoutExclusions} from '../adapters/files/exclude.js'
import {findExecutable} from '../adapters/files/executable.js'
import {isInteractive} from '../adapters/prompts/interactive.js'
import {readLastSeen, writeLastSeen} from '../adapters/state/last-seen.js'
import {eachSnapshot, readSnapshotWithSite, sendSiteSnapshot, timeOf} from '../adapters/state/site-snapshots.js'
import {deleteSnapshot, listSnapshots, recordToState, type Snapshot, stateToRecord, type Unfinished, writeSnapshot} from '../adapters/state/snapshot-store.js'
import {environmentUrlWarnings, type ScannedItem} from '../adapters/wordpress/environment-urls.js'
import {isNotFoundError} from '../adapters/wordpress/wp-client.js'
import {withoutSpinner} from '../render/spinner.js'
import {pinActive, pinVersion} from '../types/plugin.js'
import {errorMessage, isRecord} from '../utils/narrow.js'
import {pluralize} from '../utils/pluralize.js'
import {LoopressCommand} from './base.js'
import {excludedFileFor} from './diff-command.js'
import {guardProductionPush} from './guard-production-push.js'
import {type LeftOnSite, leftOnSiteMessage} from './left-on-site.js'
import {planPush, type PushChange, pushLogOverwrites, type PushPlanInput, type PushRefusal, siteOnlyPruned, splitUnchanged, withSiteFingerprints} from './push-plan.js'
import {asSiteSpells, expectedAfterCut, isUnfinished, landedWrites} from './unfinished-push.js'

type PushLogEntry = {changedOutside?: boolean | null; drift?: boolean | null; lastPush?: {appPassword?: null | string; at?: string}; resource?: string}

// `drift` is the old name of `changedOutside`, still sent by a plugin one release behind.
const changedOutside = (entry: PushLogEntry) => entry.changedOutside ?? entry.drift

type GitState = {commit?: string; commitSubject?: string; dirty?: boolean}

// The Git state the deployment record carries: the HEAD commit, its subject line and whether the
// working tree has uncommitted changes. Empty outside a Git repository (or without git), so nothing is sent then.
function gitState(): GitState {
  const gitPath = findExecutable('git')
  if (gitPath === undefined) return {}
  // Undefined when the command failed: then nothing is sent.
  const git = (args: string[]): string | undefined => {
    const result = spawnSync(gitPath, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000})
    return Boolean(result.error) || result.status !== 0 ? undefined : result.stdout.trim()
  }

  const commit = git(['rev-parse', 'HEAD'])
  if (!commit) return {}
  const commitSubject = git(['log', '-1', '--format=%s'])
  const changes = git(['status', '--porcelain', '--untracked-files=normal'])
  if (commitSubject === undefined || changes === undefined) return {}
  // The api caps the subject at 255 characters and rejects the whole record above it.
  return {commit, ...(commitSubject && {commitSubject: commitSubject.slice(0, 255)}), dirty: changes !== ''}
}

// The state to record, read before the push writes anything: a push writes in the project itself (the
// id of a new snippet), which would read as uncommitted changes. Undefined when nothing will be sent.
export function gitStateBeforePush(environment: EnvironmentConfig): GitState | undefined {
  if (!willReport(environment)) return undefined
  try {
    return gitState()
  } catch {
    return {}
  }
}

export type DeploymentStep = {command: string; status: 'failed' | 'pushed' | 'skipped'}
type DeploymentPlugins = Array<{active: boolean; slug: string; version: string}>

// Set while `lps push` runs its steps in process: they hand over what they would have posted
// instead of posting, so the run sends one record (and waits at most one timeout).
// `inSync` counts the steps that wrote nothing because every item already matched the site.
type DeploymentCollector = {inSync: number; plugins?: DeploymentPlugins}
let deploymentCollector: DeploymentCollector | undefined

export function startDeploymentCollector(): DeploymentCollector {
  deploymentCollector = {inSync: 0}
  return deploymentCollector
}

// A step of `lps push` that wrote nothing, every item already on the site.
export function collectInSyncStep(): void {
  if (deploymentCollector) deploymentCollector.inSync++
}

export function stopDeploymentCollector(): void {
  deploymentCollector = undefined
}

// Best-effort: recording must never interrupt the push flow.
export async function postDeployment(environment: EnvironmentConfig, body: {command: string | undefined; plugins?: DeploymentPlugins; status: 'failure' | 'success'; steps?: DeploymentStep[]; url: string}, git?: GitState): Promise<void> {
  await sendCloudReport({body: () => ({...body, ...(git ?? gitState())}), environment, path: '/deployments', spinner: 'Recording the deployment'})
}

// The plan's per-item statuses (core/push-plan.ts), re-exported for the push commands.
export {planRefusals, type PushChange, pushChanges, type PushRefusal} from './push-plan.js'

// One list of items an apply writes (PushCommand.applyPush): how to name each one in the plan
// (`id`) and how to write it. `write` resolves `false` for an item it left out without writing it
// (an unreadable file). `label` runs the writes as a task list titled `Push <label>`; without it
// they run in place, for a push that writes one file and prints its own lines. `plural` names the
// items in the `<plural>: N unchanged` line; without it the unchanged ones are left out silently.
// `refused`: the plan's refusals of these items (planRefusals), never written, each reported as
// `Failed to push <label>: <reason>`. `alwaysWrite`: items written even when the plan finds them
// unchanged, outside the unchanged count (the page `home`, whose write also restores the front
// page setting the comparison does not see).
export type PushBatch<T> = {
  alwaysWrite?: (item: T) => boolean
  id: (item: T) => string
  items: T[]
  label?: (item: T) => string
  plural?: string
  refused?: PushRefusal[]
  write: (item: T, task?: {output: string}) => Promise<boolean | void>
}

// What a push that failed partway did: the ids it wrote, the ids that failed, and the rollback
// snapshot it left (none when nothing changed on the site, or when it could not be saved).
export type PartialPush = {failed: string[]; restorePoint: null | string; written: string[]}

// Thrown by a write that found its item changed on the site since the push read it, before writing
// anything: the item counts as refused, not as a write that stopped partway, and keeps its
// before-state in the snapshot and last-seen, so the edit stays an outside change for the next
// push and for a rollback.
export class ChangedDuringPushError extends Error {
  override name = 'ChangedDuringPushError'
}

// Thrown before any write when the undo point cannot be saved (saveUndoPoint).
class UndoPointError extends Error {
  override name = 'UndoPointError'
}

// A write that reached the site and still failed: the report counts its item as written too.
export class SavedButFailedError extends Error {
  override name = 'SavedButFailedError'
}

// `refused`: the ids the plan refused (or a step of the apply did, with refuseInApply). They count
// as failed for the final error, never as a write that stopped partway. `untouched`: a batch
// request the site refused as a whole (writePlannedBatch), so nothing of it reached the site.
// `touched`: the only ids a batch request wrote or removed, unset for a push made of single writes.
type ActiveApply = {changes: PushChange[] | undefined; failed: string[]; firstError?: unknown; refused: string[]; skipped: Set<string>; touched?: ReadonlySet<string>; untouched?: boolean; written: string[]}

// What the undo point of the running apply is saved from (saveBeforeWriting). `ids`: the items named
// so far, `all` once a write named none (a Composer run can touch any of them).
type UndoSource = {all: boolean; beforeState: ResourceState; dir: string; ids: Set<string>; provider: ResourceStateProvider}

export function logChanges(log: (message: string) => void, changes: Array<{id: string; status: string}>, prefix = ''): void {
  for (const change of changes) log(`[dry-run] ${change.status}: ${prefix}${change.id}`)
}

export abstract class PushCommand extends LoopressCommand {
  // Passed by an aggregate command (`lps theme push`) that already confirmed production once,
  // so its steps skip that prompt while still asking their own confirmations (uninstalls).
  static override baseFlags = {
    ...LoopressCommand.baseFlags,
    overwrite: Flags.boolean({
      description: 'Push even over changes made on the site outside Loopress since your last push. Pages: also take over a same-slug page Loopress did not create',
    }),
    'production-confirmed': Flags.boolean({hidden: true}),
    // Passed by `lps <resource> rollback` to the push it runs: the snapshot being restored, so a
    // rollback cut halfway is known as one and can be finished.
    'rollback-of': Flags.string({hidden: true}),
  }

  static override honorsExclude = true

  // Set by a batch write that failed with no word from the site on whether it applied the batch
  // (a timeout, a 5xx): the site is then read again instead of being taken as unchanged.
  protected batchMayHaveLanded = false
  protected failedCount = 0
  // Set by a push that failed partway (applyPush), for the human report and the JSON error.
  protected partialPush?: PartialPush
  // A dry run's per-item preview, set by captureBeforePushState: what the push would create,
  // change or leave as it is on the site.
  protected previewChanges: PushChange[] = []
  // Both sides those statuses were computed from, for a push that details a changed item.
  protected previewStates?: {local: ResourceState; remote: ResourceState}

  // The apply running now, while its writes run (writePlanned).
  private activeApply: ActiveApply | undefined
  private gitBeforePush: GitState | undefined
  // Files the push could not read (corrupted JSON, ...), by path. Warned
  // once per run however many readers meet them, and the run ends non-zero naming them.
  private readonly leftOutFiles = new Set<string>()
  // Refusals of the production guard never reach the site, so they must not pollute the
  // deployment history with failure records.
  private refusedByGuard = false
  // The rollback snapshot writeAfterPushSnapshot saved, if any.
  private restorePoint: string | undefined
  // Whether skipUnchanged kept something (to write) and left something out (already on the site), over every call.
  private readonly seen = {changed: false, unchanged: false}
  // When captureBeforePushState started to read the site.
  private siteReadAt: string | undefined
  // The unfinished snapshot saved before the first write, until the push completes or drops it.
  private undoPoint: string | undefined
  private undoSource: undefined | UndoSource
  private readonly writtenRevisions = new Map<string, string>()

  // True when skipUnchanged left out every item: the push wrote nothing, which `lps push` sums up
  // as "Nothing to push".
  protected get inSync(): boolean {
    return !this.dryRun && !this.seen.changed && this.seen.unchanged
  }

  // The one apply of a push, once captureBeforePushState read the site and planned it: the plan's
  // writes (`writes` calls writePlanned for each list of items, which saves the undo point before
  // its first write, see saveBeforeWriting), then the rollback snapshot paired with `beforeState`
  // and the last-seen baseline (writeAfterPushSnapshot), then, when a write failed, the report of what was written, what failed and which restore point exists (rule 6:
  // the push is not rolled back) and the resource's `failed` error, else the deployment record
  // and the site's push log (recordSuccess, a no-op on a dry run). `changes`: the plan to skip
  // unchanged items with, when the resource plans its writes from other inputs than the preview's.
  // Its `removed` ids (a mirroring push, the child theme) are listed before any write (rule 6:
  // every deletion is shown before it happens, the rollback snapshot undoes it); `writes` removes
  // them with its own write. `leftOutFiles`: end the run non-zero when files could not be read
  // (failOnLeftOutFiles).
  protected async applyPush(
    options: {
      beforeState: ResourceState | undefined
      changes?: PushChange[] | undefined
      dir: string
      failed: (count: number) => string
      leftOnSite?: LeftOnSite | undefined
      leftOutFiles?: boolean
      provider: ResourceStateProvider
    },
    writes: () => Promise<void>,
  ): Promise<void> {
    const apply = newApply(options.changes)
    this.logRemovals(options.changes)
    this.activeApply = apply
    this.restorePoint = undefined
    this.undoPoint = undefined
    this.undoSource = options.beforeState && {all: false, beforeState: options.beforeState, dir: options.dir, ids: new Set(), provider: options.provider}
    // A step that throws between the writes (an unreadable locations file) still leaves what was
    // written on the site: the snapshot and the report run before its error.
    let aborted: undefined | {error: unknown}
    try {
      await writes()
    } catch (error) {
      aborted = {error}
    } finally {
      this.activeApply = undefined
      this.undoSource = undefined
    }

    if (aborted) await this.stopIfNothingWritten(aborted.error, apply, options.provider.resource)

    // The items left out as unchanged, and the refused ones, keep their before-state: an edit made
    // to them meanwhile is someone else's, not part of this push. A batch knows every id it touched:
    // anything else that changed meanwhile, a file added on the site included, is someone else's too.
    const {touched} = apply
    const omitted = touched ? (id: string) => !touched.has(id) : [...apply.skipped, ...apply.refused]
    await this.writeAfterPushSnapshot(options.provider, options.dir, options.beforeState, omitted)

    if (aborted !== undefined || apply.failed.length > 0 || this.failedCount > apply.refused.length) {
      if (aborted && apply.written.length === 0 && apply.failed.length === 0) throw aborted.error
      this.reportPartialPush(options.provider, apply)
      if (aborted) throw aborted.error
      if (this.failedCount === 0) throw apply.firstError
    }

    // With only refusals, nothing stopped partway: the push wrote everything else.
    if (this.failedCount > 0) this.error(options.failed(this.failedCount))

    if (options.leftOutFiles) this.failOnLeftOutFiles()
    await this.reportLeftOnSite(options.provider, options.dir, options.leftOnSite)
    if (!this.dryRun) await this.recordSuccess()
  }

  // Reads `provider`'s remote state right before a real push, for `writeAfterPushSnapshot` to
  // pair with the actual post-push remote state once the push completes. This read is the
  // WordPress site the push writes to, not the cloud: when it fails, the outside-edit check
  // cannot run, so the push stops before any write (rule 6) unless `--overwrite` skips that
  // check, in which case it warns and goes on with no restore point (`undefined` tells
  // `writeAfterPushSnapshot` there is nothing to complete).
  //
  // On a dry run, the same read is the preview's check against the site (see previewRemote), and
  // the reference for its per-item statuses (`previewChanges`).
  //
  // `writes` narrows the outside-edit check to the ids this push actually writes, for a push that
  // skips some local items (`lps page push <slug>`, readonly options, `lps acf push --type`).
  // `prunes` widens it to the site-only ids a pruning push deletes (hooks, routes).
  protected async captureBeforePushState(provider: ResourceStateProvider, dir: string, writes?: (id: string) => boolean, prunes?: (id: string) => boolean): Promise<ResourceState | undefined> {
    if (this.dryRun) {
      const remote = await this.previewRemote(provider, dir)
      await this.guardOutsideEdits(provider, dir, remote, {prunes, writes})
      try {
        const local = matchSite(provider, await provider.local(dir, () => {/* no progress output */}, this.wp), remote)
        this.previewStates = {local, remote}
        const {changes} = planPush({local, overwrite: this.overwrite, remote, writes})
        // Fingerprints last: previewChange() can turn an item into a `changed` one.
        this.previewChanges = withSiteFingerprints(changes.map((change) => this.previewChange(change)), remote)
      } catch (error) {
        // The push reports the unreadable files itself, but an empty `changes` must not read as
        // "nothing changes".
        this.warn(`Could not list what this push would change: ${errorMessage(error)}`)
      }

      logChanges((message) => { this.log(message); }, this.previewChanges)
      return undefined
    }

    let remote: ResourceState
    this.siteReadAt = new Date().toISOString()
    try {
      remote = await provider.remote(
        this.wp,
        (message) => {
          this.warnProvider(message)
        },
        dir,
      )
    } catch (error) {
      if (!this.overwrite) {
        this.error(`Could not read the state of ${this.siteConfig.url}, so changes made there outside Loopress cannot be checked: ${errorMessage(error)}. Retry, or pass --overwrite to skip the check.`)
      }

      this.warn(`Could not read remote state, no rollback snapshot was saved: ${errorMessage(error)}`)
      return undefined
    }

    await this.guardOutsideEdits(provider, dir, remote, {prunes, writes})
    await this.compareBeforePush(provider, dir, remote, writes)
    return remote
  }

  override async catch(err: Error): Promise<void> {
    // Unset when init() failed before resolving the environment, despite its declared type.
    if (!this.dryRun && !this.refusedByGuard && (this.siteConfig as EnvironmentConfig | undefined)) {
      await this.recordDeployment('failure')
    }

    await super.catch(err)
  }

  // The same per-item statuses as a dry run's, for skipUnchanged to leave out what the site already
  // holds. Best effort: when the files cannot be compared, `previewChanges` stays empty and every
  // item is written, as before. A false "changed" only costs a write, never a lost change.
  protected async compareBeforePush(provider: ResourceStateProvider, dir: string, remote: ResourceState, writes?: (id: string) => boolean): Promise<void> {
    try {
      const local = matchSite(provider, await provider.local(dir, () => {/* no progress output */}, this.wp), remote)
      this.previewStates = {local, remote}
      this.previewChanges = planPush({local, overwrite: this.overwrite, remote, writes}).changes.map((change) => this.previewChange(change))
    } catch {
      this.previewChanges = []
    }
  }

  // Completes the undo point with what the push left on the site: one finished snapshot in its place.
  protected async completeUndoPoint(snapshot: {afterState: ResourceState; beforeState: ResourceState; payload?: Record<string, unknown> | undefined; resource: string}): Promise<string> {
    const {payload, ...states} = snapshot
    const id = await writeSnapshot({...states, environment: this.siteConfig.name, ...(payload && {payload}), replaces: this.undoPoint, rootDir: resolve(process.cwd(), this.rootDir)})
    this.undoPoint = undefined
    return id
  }

  // Counts writes and skips made outside skipUnchanged (a prune, a push with its own comparison),
  // for inSync.
  protected countPush(changed: number, unchanged = 0): void {
    this.seen.changed ||= changed > 0
    this.seen.unchanged ||= unchanged > 0
  }

  // The push changed nothing on the site: its undo point would only hide the last real one. Best
  // effort: one left behind restores nothing, and says so.
  protected async dropUndoPoint(resource: string): Promise<void> {
    if (this.undoPoint === undefined) return
    await deleteSnapshot(resolve(process.cwd(), this.rootDir), resource, this.siteConfig.name, this.undoPoint).catch(() => {/* see above */})
    this.undoPoint = undefined
  }

  protected failOnLeftOutFiles(): void {
    if (this.leftOutFiles.size === 0) return
    const names = [...this.leftOutFiles]
    this.error(`${pluralize(names.length, 'file')} left out because they could not be read: ${names.join(', ')}.`)
  }

  // Lists what the environment's `exclude` globs (loopress.json) kept out of this push, so a
  // feature held back from it is never forgotten there.
  override async finally(error: Error | undefined): Promise<void> {
    const paths = error ? [] : heldBackPaths()
    if (paths.length > 0) {
      const prefix = this.dryRun ? '[dry-run] ' : ''
      this.log(`${prefix}Held back from ${this.siteConfig.name} (exclude in loopress.json): ${paths.join(', ')}`)
    }

    await super.finally(error)
  }

  protected async guardProductionPush(): Promise<void> {
    await guardProductionPush({
      dryRun: this.dryRun,
      error: (message) => this.error(message),
      onRefuse: () => {
        this.refusedByGuard = true
      },
      siteConfig: this.siteConfig,
      yes: this.yes || this.productionConfirmed,
    })
  }

  // True when this machine has pushed no `resource` to the current environment yet (no snapshot):
  // an id found in a local file can then belong to another site (same WordPress post ids), so the
  // caller checks it against the site's object at that id before writing over it. Never true under
  // `--overwrite`, which is the way to force it.
  protected async idsFromElsewhere(resource: string): Promise<boolean> {
    if (this.overwrite) return false
    try {
      const root = resolve(process.cwd(), this.rootDir)
      // A no-op push stores no snapshot but refreshes last-seen, which also proves the ids were verified.
      if ((await readLastSeen(root, resource, this.siteConfig.name)) !== undefined) return false
      // A push that did not finish proves nothing about the ids it had not reached.
      return (await listSnapshots(root, resource, this.siteConfig.name)).every((snapshot) => snapshot.unfinished)
    } catch {
      return false
    }
  }

  override async init(): Promise<void> {
    await super.init()
    await this.guardProductionPush()
    // A step of `lps push` posts nothing: the run read the state itself.
    if (!deploymentCollector && !this.dryRun) this.gitBeforePush = gitStateBeforePush(this.siteConfig)
  }

  // What a write answered, for refuseChangedDuringPush() on a second write of the same item.
  protected noteWritten(id: string, response: unknown): void {
    if (isRecord(response) && typeof response.revision === 'string') this.writtenRevisions.set(id, response.revision)
  }

  // What the push does to one item, as planned from the states, for a resource whose state doesn't tell a creation from a
  // change (Global Styles).
  protected previewChange(change: PushChange): PushChange {
    return change
  }

  // A dry run used to stay local, so it announced "pushed" for a resource the site would refuse
  // (ACF or Rank Math missing: a 400 or 409 on the real push). It now reads the site the same way
  // `lps diff` does and fails the same way, so the preview, and the MCP server's preview and
  // pre-apply check built on it, see what the real push will hit.
  protected async previewRemote(provider: ResourceStateProvider, dir: string): Promise<ResourceState> {
    try {
      return await provider.remote(this.wp, () => {/* no progress output */}, dir)
    } catch (error) {
      this.error(`The site would refuse this push: ${errorMessage(error)}`)
    }
  }

  // The remote state before a push whose resource has no local directory to check outside
  // edits against (Composer): only the read for its rollback snapshot and its plan,
  // as best effort as captureBeforePushState's.
  protected async readStateForSnapshot(provider: ResourceStateProvider): Promise<ResourceState | undefined> {
    if (this.dryRun) return undefined
    try {
      return await provider.remote(
        this.wp,
        (message) => {
          this.warnProvider(message)
        },
        '',
      )
    } catch (error) {
      this.warn(`Could not read remote state for a rollback snapshot: ${errorMessage(error)}`)
      return undefined
    }
  }

  protected async recordDeployment(status: 'failure' | 'success'): Promise<void> {
    // Inside `lps push`, the steps only report the plugin inventory: the run posts one record.
    if (deploymentCollector) {
      const {plugins} = this.pushedPlugins(status)
      if (plugins) deploymentCollector.plugins = plugins
      return
    }

    await postDeployment(this.siteConfig, {command: this.id, status, url: this.siteConfig.url, ...this.pushedPlugins(status)}, this.gitBeforePush)
  }

  protected async recordSuccess(): Promise<void> {
    if (this.dryRun) return
    if (this.inSync) collectInSyncStep()
    await this.recordDeployment('success')
    await this.reportPushToSite()
  }

  // Refuses to write an item that changed on the site since this push read it (`beforeState`),
  // before any write: what the site holds now is in no rollback snapshot, so overwriting it would
  // lose it. `now` is the item just read for the write, in the form of the state, undefined when the
  // site has none. `--overwrite` skips it, like the outside-change check it extends.
  protected refuseChangedDuringPush(item: {beforeState: ResourceState | undefined; id: string; label: string; now: unknown; resource: string; revision: string | undefined}): void {
    if (this.overwrite || item.beforeState === undefined) return
    // Two files for one item: the site must still hold what the first one wrote, known by the
    // revision its write answered with (none from a plugin that sends no revision).
    if (this.activeApply?.written.includes(item.id)) {
      const written = this.writtenRevisions.get(item.id)
      if (written === undefined || written === item.revision) return
    } else {
      const before = item.beforeState.get(item.id)
      // An entry is an object, or absent: anything else is no state to compare with, the revision
      // precondition alone guards that write.
      if (before !== undefined && !isRecord(before)) return
      if (isDeepStrictEqual(item.now, before)) return
    }

    throw new ChangedDuringPushError(`${item.label} changed on ${this.siteConfig.url} while this push ran, so it was not written. Review with \`lps diff --only ${item.resource}\`, then push again.`)
  }

  // A refusal only a step of the apply can find (a same-slug page the site says Loopress did not
  // create, declined at the prompt): the items count as failed, not as writes that stopped partway.
  protected refuseInApply(ids: string[]): void {
    this.activeApply?.refused.push(...ids)
    this.failedCount += ids.length
  }

  // One line naming what the site holds and no local file does, from the states the push read.
  // Never for an excluded item, nor when a local file could not be read.
  protected async reportLeftOnSite(provider: ResourceStateProvider, dir: string, how: LeftOnSite | undefined): Promise<void> {
    const states = this.previewStates
    if (!how || !states || this.leftOutFiles.size > 0) return
    const {covers, label, noun, plural, rm} = how
    let left = [...states.remote].filter(([id]) => !states.local.has(id) && (covers?.(id) ?? true) && !excludedFileFor(dir, id, provider))
    // An excluded file can hold an identity its name doesn't give (`forms/7-contact.json`): read
    // every file to tell.
    if (left.length > 0 && hasExclusions()) {
      const unread: string[] = []
      const all = await withoutExclusions(async () => provider.local(dir, (message) => {
        if (message.startsWith('Skipping "')) unread.push(message)
      }, this.wp))
      left = unread.length > 0 ? [] : left.filter(([id]) => !all.has(id))
    }

    if (left.length === 0) return
    const ids = left.map(([id]) => id)
    this.warn(leftOnSiteMessage({env: this.requestedEnv, ids, names: left.map(([id, value]) => label?.(id, value) ?? id), noun, plural, rm}))
  }

  // A push that failed partway is not rolled back: say what reached the site, what did not, and how
  // to undo it. Kept for the JSON error (toErrorJson).
  protected reportPartialPush(provider: ResourceStateProvider, apply: {failed: string[]; written: string[]}): void {
    const restorePoint = this.restorePoint ?? null
    this.partialPush = {failed: apply.failed, restorePoint, written: apply.written}
    if (this.dryRun) return
    const command = `lps ${topicOf(this.id ?? provider.resource)} rollback`
    const env = shellWord(this.siteConfig.name)
    const undo = restorePoint === null ? 'No restore point was saved by this push.' : `Restore point: snapshot ${restorePoint}, undo with \`${command} --env ${env} --to ${restorePoint}\`.`
    const written = apply.written.length > 0 ? apply.written.join(', ') : 'nothing'
    const failed = apply.failed.length > 0 ? `, failed: ${apply.failed.join(', ')}` : ''
    this.warn(`This push stopped partway and was not rolled back. Written: ${written}${failed}. ${undo}`)
  }

  // Tells the plugin this push finished, for its Overview tab and the "managed by Loopress"
  // warnings in wp-admin: one record per command (`this.id`, e.g. `acf:push`), since a single push
  // sends one request per item. Best-effort like recordDeployment: a plugin older than the push
  // log answers 404, one that doesn't know this command 400, neither may fail a push that landed.
  protected async reportPushToSite(): Promise<void> {
    if (!this.id) return

    try {
      // Bounded: the site fingerprints the pushed resource before answering, which a large
      // site can make slow, and a finished push must not wait on its own bookkeeping.
      await this.wp.post('loopress/v1/pushes', {resource: this.id}, {timeoutMs: 5000})
    } catch {
      // non-blocking, see above
    }
  }

  // Reports one failed Listr task: status lines go through `task.output` when running inside a
  // Listr renderer (this.warn would race with the repaint), and fall back to `this.warn` when
  // called without a task (e.g. directly in tests). Both reach the JSON output. Rethrowing is what
  // lets Listr mark the task failed (red cross) instead of completed; `exitOnError: false` on the
  // list still lets sibling tasks run, and the accumulated `failedCount` drives the command's final
  // "N failed" error.
  protected reportTaskFailure(message: string, error: unknown, task?: {output: string}): never {
    if (task) {
      task.output = message
      this.collectWarning(message)
    } else this.warn(`  ${message}`)

    this.failedCount++
    throw error
  }

  // Shared shape of every resource's push list: sequential (`concurrent: false` avoids
  // clobbering `failedCount` and interleaving WordPress writes), and a failing item never
  // stops its siblings (`exitOnError: false`) so `failedCount` reflects every failure, not
  // just the first. `label` feeds the "Push <label>" task title; `task` does the actual work
  // and reports its own failure through `reportTaskFailure`.
  protected async runPushTasks<T>(
    items: T[],
    label: (item: T) => string,
    task: (item: T, task?: {output: string}) => Promise<void>,
  ): Promise<void> {
    await withoutSpinner(async () => {
      await new Listr(
        items.map((item) => ({
          task: async (_ctx, taskCtx) => task(item, taskCtx),
          title: `Push ${label(item)}`,
        })),
        {concurrent: false, exitOnError: false, renderer: this.jsonEnabled() ? 'silent' : 'default'},
      ).run()
    })
  }

  // Saves the undo point before the items `ids` are written or deleted (undefined: any item of the
  // resource): called by the writePlanned* methods, and by a step that writes on its own. The first
  // call saves it, a later one with new ids saves it again with them. Nothing on a dry run, nor
  // when the site could not be read before the push (--overwrite went on with no restore point).
  protected async saveBeforeWriting(ids: string[] | undefined): Promise<void> {
    const source = this.undoSource
    if (!source || source.all || this.dryRun || ids?.length === 0) return
    const known = source.ids.size
    source.all = ids === undefined
    source.ids = new Set([...source.ids, ...(ids ?? [])])
    if (!source.all && source.ids.size === known && this.undoPoint !== undefined) return

    const {beforeState, dir, provider} = source
    await this.saveUndoPoint({
      beforeState,
      payload: async () => provider.snapshotPayload?.(dir),
      planned: this.previewStates?.local,
      resource: provider.resource,
      writes: source.all ? undefined : [...source.ids],
    })
  }

  // Rule 6: what a push overwrites can be undone even when the push never ends. Saves the state it
  // read before its first write as an unfinished snapshot, on this machine only: completeUndoPoint
  // or dropUndoPoint ends it. When it cannot be saved nothing is written, unless --overwrite.
  // `planned`: what the push is about to write, `writes` the ids it writes or deletes (undefined: any).
  protected async saveUndoPoint(point: {
    beforeState: ResourceState
    payload?: () => Promise<Record<string, unknown> | undefined>
    planned: ResourceState | undefined
    // The push replaces what nothing else keeps: --overwrite does not go on without the undo point.
    required?: boolean
    resource: string
    writes: string[] | undefined
  }): Promise<void> {
    const {beforeState, resource, writes} = point
    const planned = new Map([...(point.planned ?? [])].filter(([id]) => writes?.includes(id) ?? true))
    try {
      const payload = await point.payload?.()
      this.undoPoint = await writeSnapshot({
        afterState: beforeState,
        beforeState,
        environment: this.siteConfig.name,
        ...(payload && {payload}),
        replaces: this.undoPoint,
        resource,
        rootDir: resolve(process.cwd(), this.rootDir),
        unfinished: {
          planned: stateToRecord(planned),
          ...(this.siteReadAt !== undefined && {readAt: this.siteReadAt}),
          ...(this.rollbackOf !== undefined && {rollbackOf: this.rollbackOf}),
          ...(writes && {writes}),
        },
      })
    } catch (error) {
      this.stopWithoutUndoPoint(errorMessage(error), point.required)
    }
  }

  // A file the push cannot read is left out with one warning (however many readers meet it), and
  // `failOnLeftOutFiles` ends the run non-zero once the other files were handled.
  protected skipFile(message: string): void {
    const file = /^Skipping "(.*?)"/u.exec(message)?.[1] ?? message
    if (this.leftOutFiles.has(file)) return
    this.leftOutFiles.add(file)
    this.warn(message)
  }

  // On a real push, leaves out the items the site already holds as they are in the files (the
  // statuses captureBeforePushState computed, the same comparison as `lps diff`) and counts them
  // in one line instead of listing them. A dry run keeps every item: its preview already says
  // which ones are unchanged.
  // `changes`: the plan to skip with, when the resource plans its writes from other inputs.
  protected skipUnchanged<T>(items: T[], id: (item: T) => string, plural: string, changes = this.previewChanges): T[] {
    if (this.dryRun) return items
    const {unchanged, write} = splitUnchanged(items, id, changes)
    if (unchanged > 0) this.log(`${plural}: ${unchanged} unchanged`)
    this.countPush(write.length, unchanged)
    return write
  }

  // A change made on the site outside Loopress that this push would undo: refused, or asked in a
  // terminal. A dry run only previews: it says what the real push would stop on.
  protected async stopOnOutsideChange(message: string): Promise<void> {
    if (this.dryRun) {
      this.warn(message)
      return
    }

    if (!isInteractive()) this.error(message)

    this.warn(message)
    if (!(await confirm({default: false, message: 'Overwrite those changes?'}))) this.error('Aborted.')
  }

  // Stops the push before it writes what it could not undo, unless --overwrite. `required`: even then.
  protected stopWithoutUndoPoint(reason: string, required = false): void {
    if (required) {
      throw new UndoPointError(`Could not save the undo point of this push, so it stopped before writing: ${reason}. It would replace files changed on the server that nothing else keeps. Fix that and push again.`)
    }

    if (!this.overwrite) {
      throw new UndoPointError(`Could not save the undo point of this push, so it stopped before writing: ${reason}. Fix that and push again, or pass --overwrite to push without one.`)
    }

    this.warn(`Could not save the undo point of this push, going on without it: ${reason}`)
  }

  // The JSON error of a push that failed partway also carries what it did (reportPartialPush).
  protected override toErrorJson(err: unknown): unknown {
    const json: unknown = super.toErrorJson(err)
    return this.partialPush && isRecord(json) ? {...json, partialPush: this.partialPush} : json
  }

  // Absolute URLs to another environment of the project in what this push sends: warned about,
  // never rewritten, on a dry run too.
  protected warnEnvironmentUrls(items: ScannedItem[]): void {
    const prefix = this.dryRun ? '[dry-run] ' : ''
    for (const warning of environmentUrlWarnings(items, this.siteConfig, this.projectEnvironments)) this.warn(`${prefix}${warning}`)
  }

  // The site was not read again after the push, or the finished snapshot not written: the one saved
  // before the first write stays, when there is one, and `rollback` works from it.
  protected warnUncompleted(error: unknown): void {
    if (this.undoPoint === undefined) {
      this.warn(`Could not save a rollback snapshot after this push: ${errorMessage(error)}`)
      return
    }

    this.restorePoint = this.undoPoint
    this.warn(`Could not complete the rollback snapshot of this push: ${errorMessage(error)}. The one saved before its first write is kept: ${this.undoPoint}.`)
  }

  // A dry run's `Would push` line for one item. The preview already printed that item's status
  // (`changed`, `unchanged`, `created`): a second line would contradict it, so it speaks only
  // when the preview could not be computed.
  protected wouldPush(message: string, task?: {output: string}): void {
    if (this.previewChanges.length > 0) return
    if (task) task.output = `[dry-run] Would push: ${message}`
  }

  // Pairs `beforeState` (from captureBeforePushState, read before this push touched anything)
  // with a fresh remote read taken right after the push, and writes both as one rollback
  // snapshot. Reading the after-state from WordPress itself, rather than assuming it matches
  // the local files that were pushed, is what keeps this correct for every resource's own
  // partial-push semantics: a readonly option skipped by `option push`, a snippet or form
  // that gets a server-assigned id on create, a theme-style push that only touches the
  // active stylesheet, an API/hook push that leaves server-side files alone only with `--no-prune`.
  // `lps <resource> rollback`'s outside change check compares the environment's state at rollback time
  // against exactly this after-state, so it has to be what actually landed, not what was sent.
  // `omitted`: ids this push deliberately did not send (unchanged, or refused), or a test for them. Their after-state stays the
  // before-state, so an edit made to them during the push is an outside change for rollback, not part of it.
  protected async writeAfterPushSnapshot(
    provider: ResourceStateProvider,
    dir: string,
    beforeState: ResourceState | undefined,
    omitted: ((id: string) => boolean) | Iterable<string>,
  ): Promise<void> {
    if (!beforeState || this.dryRun) return

    // This push wrote nothing: a difference now can only be someone else's edit, which must not
    // become rollback's target nor the baseline the outside-edit check compares with.
    if (this.inSync) {
      await this.dropUndoPoint(provider.resource)
      try {
        await this.refreshLastSeen(provider, beforeState)
      } catch (error) {
        this.warn(`Could not save the state of this push: ${errorMessage(error)}`)
      }

      return
    }

    try {
      const readAfter = async () =>
        provider.remote(
          this.wp,
          (message) => {
            this.warnProvider(message)
          },
          dir,
        )
      // Read twice before giving up: the writes have landed, and without this read the push keeps
      // no rollback point and no baseline (the next push would call its own writes an outside change).
      const afterState = await readAfter().catch(async () => readAfter())
      const omittedIds = typeof omitted === 'function' ? [...new Set([...beforeState.keys(), ...afterState.keys()])].filter((id) => omitted(id)) : omitted
      for (const id of omittedIds) {
        const before = beforeState.get(id)
        // Absent before (an item created on the site during the push): absent after.
        if (before === undefined) afterState.delete(id)
        else afterState.set(id, before)
      }

      // Nothing changed on the site: a snapshot would only push the last real change out of
      // `rollback`'s default target, so none is stored. The baseline below is still refreshed.
      const changed = !isDeepStrictEqual(afterState, beforeState)
      if (changed) {
        const payload = await provider.snapshotPayload?.(dir)
        this.restorePoint = await this.completeUndoPoint({afterState, beforeState, payload, resource: provider.resource})
        await sendSiteSnapshot(this.siteSnapshots, {afterState, beforeState, ...(payload && {payload}), resource: provider.resource})
      } else await this.dropUndoPoint(provider.resource)

      await this.refreshLastSeen(provider, afterState)
    } catch (error) {
      this.warnUncompleted(error)
    }
  }

  // One list of the plan's writes, inside applyPush: on a real push, the items the site already
  // holds as they are (the plan's `unchanged`) are left out and counted, like skipUnchanged; each
  // item the plan refused fails with its reason; each other item is written by `batch.write`, its
  // id recorded as written or failed for the report. Returns the ids written.
  protected async writePlanned<T>(batch: PushBatch<T>): Promise<string[]> {
    // Outside an apply (a resource's step run alone), nothing is recorded for a report.
    const apply = this.activeApply ?? newApply()
    const refused = new Map(batch.refused?.map((refusal) => [refusal.id, refusal.reason]))
    const kept = (item: T) => refused.has(batch.id(item)) || (batch.alwaysWrite?.(item) ?? false)
    let {items} = batch
    if (!this.dryRun) {
      const planned = items.filter((item) => !kept(item))
      const changes = apply.changes ?? this.previewChanges
      const {unchanged, write} = splitUnchanged(planned, batch.id, changes)
      for (const id of leftOut(planned, write, batch.id)) apply.skipped.add(id)
      if (unchanged > 0 && batch.plural !== undefined) this.log(`${batch.plural}: ${unchanged} unchanged`)
      const toWrite = new Set(write)
      const differs = new Set(changes.filter((change) => change.status !== 'unchanged').map((change) => change.id))
      // A kept item the plan sees as changed is written too (an alwaysWrite one, e.g. `home`).
      this.countPush(items.filter((item) => toWrite.has(item) || (!refused.has(batch.id(item)) && differs.has(batch.id(item)))).length, unchanged)
      items = items.filter((item) => kept(item) || toWrite.has(item))
    }

    await this.saveBeforeWriting(items.map((item) => batch.id(item)).filter((id) => !refused.has(id)))

    const written: string[] = []
    const writeOne = async (item: T, task?: {output: string}) => {
      const reason = refused.get(batch.id(item))
      if (reason !== undefined) {
        apply.refused.push(batch.id(item))
        this.reportTaskFailure(`Failed to push ${batch.label?.(item) ?? batch.id(item)}: ${reason}`, new Error(reason), task)
      }

      try {
        if ((await batch.write(item, task)) === false) return
      } catch (error) {
        if (error instanceof ChangedDuringPushError) apply.refused.push(batch.id(item))
        else {
          apply.failed.push(batch.id(item))
          apply.firstError ??= error
          if (error instanceof SavedButFailedError) apply.written.push(batch.id(item))
        }

        throw error
      }

      written.push(batch.id(item))
      apply.written.push(batch.id(item))
    }

    const {label} = batch
    if (label) {
      await this.runPushTasks(items, label, writeOne)
    } else {
      for (const item of items) {
        try {
          // eslint-disable-next-line no-await-in-loop -- one write after the other, like the task list
          await writeOne(item)
        } catch {
          // recorded by writeOne, reported by applyPush
        }
      }
    }

    return written
  }

  // One write that sends every item of the plan at once (a Composer sync replaces its whole
  // section), inside applyPush: left out, its items kept at their before-state, when the plan leaves
  // every item unchanged and nothing else asks for it (`force`). A failed write changed nothing on
  // the site, so its error is the push's, with no partial report. Returns whether it ran.
  protected async writePlannedAll(write: () => Promise<void>, force = false): Promise<boolean> {
    const apply = this.activeApply ?? newApply()
    const changes = apply.changes ?? this.previewChanges
    const changed = changes.filter((change) => change.status !== 'unchanged').map((change) => change.id)
    if (!force && changes.length > 0 && changed.length === 0) {
      for (const change of changes) apply.skipped.add(change.id)
      return false
    }

    await this.saveBeforeWriting(undefined)
    await write()
    apply.written.push(...changed)
    return true
  }

  // The plan's writes of a resource that sends them all in one request (route, hook): on a real push,
  // the items the site already holds are left out and counted (skipUnchanged), the others handed to
  // `write` together. `write` throws when the site refused the whole request, which leaves the
  // site unchanged: nothing is recorded as written and applyPush keeps no snapshot. When it cannot
  // tell (`batchMayHaveLanded`), applyPush reads the site again. A dry run writes
  // nothing. `removes`: the ids the same request deletes.
  protected async writePlannedBatch<T>(batch: {id: (item: T) => string; items: T[]; plural: string; removes: string[]; write: (items: T[]) => Promise<void>}): Promise<void> {
    if (this.dryRun) return
    const apply = this.activeApply
    const write = this.skipUnchanged(batch.items, batch.id, batch.plural, apply?.changes ?? this.previewChanges)
    const touched = [...batch.removes, ...write.map((item) => batch.id(item))]
    if (apply) apply.touched = new Set(touched)
    await this.saveBeforeWriting(touched)
    try {
      await batch.write(write)
    } catch (error) {
      if (apply) apply.untouched = !this.batchMayHaveLanded
      throw error
    }

    apply?.written.push(...write.map((item) => batch.id(item)))
  }

  // The outside-edit check for a machine with no baseline (CI, a fresh checkout): the site records
  // each resource's last push and whether it changed since (`changedOutside`). Resource level: refuses when
  // the resource changed outside Loopress and this push would change at least one object. A plugin without the
  // route or the field, or a failing request, cannot be checked: the push refuses (a dry run warns)
  // unless `--overwrite`. A site Loopress never pushed to (no entry, no last push) has nothing to
  // overwrite and passes.
  private async guardFromPushLog(provider: ResourceStateProvider, dir: string, remote: ResourceState, {prunes, writes}: Pick<PushPlanInput, 'prunes' | 'writes'>): Promise<void> {
    if (!this.id) return

    const {entry, unreadable} = await this.readPushLog()

    if (unreadable !== undefined) {
      const message = `${this.siteConfig.url} cannot be checked for changes made outside Loopress: ${unreadable}. Update Loopress Full, or pass --overwrite.`
      if (this.dryRun) {
        this.warn(message)
        return
      }

      this.error(message)
    }

    if (!entry || changedOutside(entry) !== true) return

    let local: ResourceState
    try {
      local = matchSite(provider, await provider.local(dir, () => {/* no progress output */}, this.wp), remote)
    } catch (error) {
      this.error(`Could not check for changes made on ${this.siteConfig.url} outside Loopress: ${errorMessage(error)}. Retry, or pass --overwrite.`)
    }

    const pruned = siteOnlyPruned(local, remote, prunes)
    if (pruned.length === 0 && !pushLogOverwrites(local, remote, writes)) return

    const pushedAt = entry.lastPush?.at
    const by = entry.lastPush?.appPassword
    const details = [pushedAt && relativeAge(pushedAt), by && `from "${by}"`].filter(Boolean).join(', ')
    const since = details ? ` (${details})` : ''
    const message =
      `${provider.title} changed on ${this.siteConfig.url} since the last push${since}. ` +
      (pruned.length > 0 ? `This push would delete: ${pruned.join(', ')}. ` : '') +
      `Run \`lps ${topicOf(this.id)} pull\` to keep the change, or pass --overwrite.`
    await this.stopOnOutsideChange(message)
  }

  // Refuses to silently overwrite a change made on the site outside Loopress (wp-admin, another
  // tool) since this machine's last push. A deletion made there is such a change: an id the
  // baseline holds and the site no longer has is flagged. What Loopress deleted itself (`rm`, a
  // pruning push, a rollback) left the baseline with it. Any other id is flagged only when both hold:
  // - the site no longer matches what that push left (the latest snapshot's `afterState`, the
  //   same reference rollback's outside change check uses), and
  // - this push would write a different value over it (local differs from the site), so a
  //   `pull` that already brought the change into the local files is no reason to stop.
  // Only ids present locally count: a push is additive, it never touches a site-only id. And a
  // file the site lists without its content (too large to send) can't be compared, so it would
  // otherwise block every push.
  // What the check compares against is, in order: what this machine last saw, its latest local snapshot, the
  // latest snapshot kept on the site (CI, a teammate's laptop, a fresh checkout), and when the
  // site has none, its push log.
  private async guardOutsideEdits(provider: ResourceStateProvider, dir: string, remote: ResourceState, {prunes, writes}: Pick<PushPlanInput, 'prunes' | 'writes'>): Promise<void> {
    if (this.overwrite) return

    const rootDir = resolve(process.cwd(), this.rootDir)
    // The last time this machine saw the site, by a pull or a push: a pull moves the baseline.
    const lastSeen = await readLastSeen(rootDir, provider.resource, this.siteConfig.name)
    let snapshot: Awaited<ReturnType<typeof readSnapshotWithSite>> | undefined
    try {
      snapshot = await readSnapshotWithSite(this.siteSnapshots, rootDir, provider.resource, this.siteConfig.name)
    } catch {
      // No earlier push, from this machine or recorded on the site.
    }

    const cut = snapshot && asSiteSpells(snapshot, remote, provider.matchSite)
    const baseline = newestBaseline(lastSeen, cut, remote, provider.readsTrackedOnly === true)
    if (!baseline) {
      // Never pulled nor pushed from this machine, and no snapshot on the site: its push log tells.
      await this.guardFromPushLog(provider, dir, remote, {prunes, writes})
      return
    }

    const {since} = baseline
    let completed = baseline.expected
    let local: ResourceState
    // Unreadable files are skipped with a warning, so a failure here is a snapshot's or the site's
    // (ACF's normalize route): the check can't run, and a push must not go on unchecked.
    try {
      if (provider.readsTrackedOnly) {
        completed = await completeBaseline(completed, eachSnapshot(this.siteSnapshots, rootDir, provider.resource, this.siteConfig.name), {lastSeen, remote, writes})
      }

      local = await provider.local(dir, () => {/* no progress output */}, this.wp)
    } catch (error) {
      this.error(`Could not check for changes made on ${this.siteConfig.url} outside Loopress: ${errorMessage(error)}. Retry, or pass --overwrite.`)
    }

    const expected = provider.matchBaseline?.(completed, remote) ?? completed

    // A site-only item a pruning push deletes counts only against what this machine saw itself,
    // even when a newer snapshot is the baseline above (a teammate's push after this machine's
    // pull): the site's latest snapshot can lag behind the site (a write that saved none), and a
    // fresh checkout pruning what it never saw is the push's documented mirroring.
    // What an unfinished push of this machine wrote after that is its own.
    const seen = lastSeen?.state && new Map([...lastSeen.state, ...(cut && isUnfinished(cut) && cut.createdAt >= lastSeen.updatedAt ? landedWrites(cut, remote) : [])])
    const pruned = seen
      ? planPush({baseline: seen, local, overwrite: this.overwrite, prunes, remote, writes: () => false}).refused.ids
      : []
    const overwritten = [...new Set([...planPush({baseline: expected, local, overwrite: this.overwrite, remote, writes}).refused.ids, ...pruned])]
    if (overwritten.length === 0) return

    const named = overwritten.map((id) => (remote.has(id) ? id : `${id} (deleted on the site)`))
    const message =
      `Changed on ${this.siteConfig.url} outside Loopress ${since}, this push would overwrite: ${named.join(', ')}. ` +
      `Review with \`lps diff --only ${provider.resource}\`, bring the site's version into your files, or pass --overwrite.`
    await this.stopOnOutsideChange(message)
  }

  // applyPush lists the plan's removals before any write (rule 6), not on a dry run.
  private logRemovals(changes: PushChange[] | undefined): void {
    if (!changes) return
    const removed = changes.filter((change) => change.status === 'removed').map((change) => change.id)
    if (!this.dryRun && removed.length > 0) this.log(`Removing what the project no longer has: ${removed.join(', ')}`)
  }

  // The plugin inventory of a landed `plugin:push` (a full `lps push` runs it as a step), read from
  // loopress.json: slug, pinned version and whether it must be active. Other commands send none.
  private pushedPlugins(status: 'failure' | 'success'): {plugins?: Array<{active: boolean; slug: string; version: string}>} {
    if (status !== 'success' || this.id !== 'plugin:push') return {}
    const plugins = Object.entries(this.localConfig.plugins ?? {}).map(([slug, pin]) => ({active: pinActive(pin), slug, version: pinVersion(pin)}))
    return {plugins}
  }

  // The site's push log entry for this resource, or why the log cannot be relied on.
  private async readPushLog(): Promise<{entry?: PushLogEntry | undefined; unreadable?: string}> {
    try {
      const summary = await this.wp.get<{resources?: PushLogEntry[]}>('loopress/v1/pushes', {timeoutMs: 5000})
      if (!Array.isArray(summary.resources)) return {unreadable: 'the push log has an unexpected format'}
      const entry = summary.resources.find((resource) => resource.resource === this.id)
      if (entry?.lastPush && changedOutside(entry) === undefined) return {unreadable: 'the push log does not report changes made on the site'}
      return {entry}
    } catch (error) {
      return {unreadable: isNotFoundError(error) ? 'its Loopress plugin has no push log' : errorMessage(error)}
    }
  }

  private async refreshLastSeen(provider: ResourceStateProvider, state: ResourceState): Promise<void> {
    const rootDir = resolve(process.cwd(), this.rootDir)
    const keys = state.keys().map((key) => provider.lastSeenKey?.(key) ?? key).toArray()
    // The push of a rollback only tracks the items it restores: the others keep what was recorded, or
    // the next push would take each of them for an outside change.
    const previous = this.rollbackOf !== undefined && provider.readsTrackedOnly ? await readLastSeen(rootDir, provider.resource, this.siteConfig.name) : undefined
    await writeLastSeen(rootDir, provider.resource, this.siteConfig.name, {
      keys: [...(previous?.keys ?? []), ...keys],
      state: new Map([...(previous?.state ?? []), ...state]),
    })
  }

  // The end of a push stopped before the site changed: nothing to read again, no snapshot, no partial
  // report. Returns when something may have been written.
  private async stopIfNothingWritten(error: unknown, apply: ActiveApply, resource: string): Promise<void> {
    // The undo point could not be saved: the push stopped before its first write.
    if (error instanceof UndoPointError && this.undoPoint === undefined) this.error(error.message)
    // An atomic batch the site refused left it as it was.
    if (!apply.untouched || apply.written.length > 0) return
    await this.dropUndoPoint(resource)
    throw error
  }

  // What a resource state reader reports: a file it skipped is left out of the run, anything
  // else is a plain warning.
  private warnProvider(message: string): void {
    if (message.startsWith('Skipping "')) this.skipFile(message)
    else this.warn(message)
  }
}

// What the outside-edit check compares the site with, and what that is, for its message: a fresh
// clone has no record of its own, only the snapshot of the last push, from any machine. Undefined:
// neither. The newest observation wins: a push whose last-seen write failed, or that did not
// finish, leaves a snapshot newer than the record. A push that did not finish never updated the
// record, so its snapshot wins a tie too.
function newestBaseline(lastSeen: Awaited<ReturnType<typeof readLastSeen>>, snapshot: Snapshot | undefined, remote: ResourceState, readsTrackedOnly: boolean): undefined | {expected: ResourceState; since: string} {
  const snapshotIsNewer =
    lastSeen && snapshot && (isUnfinished(snapshot) ? snapshot.createdAt >= lastSeen.updatedAt : snapshot.createdAt > lastSeen.updatedAt)
  if (!snapshotIsNewer && lastSeen?.state) {
    return {expected: lastSeen.state, since: `since this machine last pulled or pushed (${lastSeen.updatedAt})`}
  }

  if (!snapshot) return undefined
  if (isUnfinished(snapshot)) return cutPushBaseline(lastSeen, snapshot, remote, readsTrackedOnly)

  return {expected: recordToState(snapshot.afterState), since: `since the last push (${snapshot.createdAt})`}
}

// A push that only reads what it tracks leaves a snapshot (a rollback: what it restores), and a
// record from a fresh checkout, without the other items: that is no reason to take their value for
// an outside edit. Each is completed with the newest observation of it, an older snapshot or what
// this machine saw since. Only items the site holds (one deleted on purpose is not "deleted") and
// this push writes: a readonly option must not stop it on a snapshot that cannot be read.
async function completeBaseline(
  known: ResourceState,
  snapshots: AsyncIterable<Snapshot>,
  {lastSeen, remote, writes}: Pick<PushPlanInput, 'writes'> & {lastSeen: Awaited<ReturnType<typeof readLastSeen>>; remote: ResourceState},
): Promise<ResourceState> {
  const missing = new Set(remote.keys().filter((id) => writes?.(id) ?? true))
  for (const id of known.keys()) missing.delete(id)
  if (missing.size === 0) return known

  const state = new Map(known)
  const recorded = lastSeen?.state ?? new Map<string, unknown>()
  for await (const snapshot of snapshots) {
    const seenSince = lastSeen !== undefined && timeOf(lastSeen.updatedAt) >= timeOf(snapshot.createdAt)
    const newer = seenSince ? recorded : undefined
    const after = recordToState(snapshot.afterState)
    takeMissing(state, missing, after, newer)
    dropRemoved(state, missing, {after, before: snapshot.beforeState, newer})
    if (missing.size === 0) return state
  }

  // What was recorded and no snapshot holds.
  takeMissing(state, missing, recorded)
  return state
}

// Moves into `state` the `missing` items `held` has, as `newer` knows them when it does.
function takeMissing(state: ResourceState, missing: Set<string>, held: ResourceState, newer?: ResourceState): void {
  for (const id of missing) {
    if (!held.has(id)) continue
    state.set(id, newer?.has(id) ? newer.get(id) : held.get(id))
    missing.delete(id)
  }
}

// What a push removed has no older value to compare with: found again, it was made outside.
function dropRemoved(state: ResourceState, missing: Set<string>, {after, before, newer}: {after: ResourceState; before: Snapshot['beforeState']; newer: ResourceState | undefined}): void {
  const removed = Object.keys(before).filter((id) => missing.has(id) && !after.has(id))
  for (const id of removed) {
    if (newer?.has(id)) state.set(id, newer.get(id))
    missing.delete(id)
  }
}

function newApply(changes?: PushChange[]): ActiveApply {
  return {changes, failed: [], refused: [], skipped: new Set(), written: []}
}

// `theme:child:push` as the user types its topic: `theme child`.
function topicOf(id: string): string {
  return id.split(':').filter((part) => part !== 'push').join(' ')
}

// The ids of `items` not in `kept`.
function leftOut<T>(items: T[], kept: T[], id: (item: T) => string): string[] {
  const written = new Set(kept)
  return items.filter((item) => !written.has(item)).map((item) => id(item))
}

// An environment name as one shell word, for a command the user copies.
function shellWord(value: string): string {
  if (/^[\w.-]+$/u.test(value)) return value
  const escaped = value.replaceAll("'", String.raw`'\''`)
  return `'${escaped}'`
}

function relativeAge(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (Number.isNaN(minutes)) return iso
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  return `${Math.round(hours / 24)} days ago`
}

function matchSite(provider: ResourceStateProvider, local: ResourceState, remote: ResourceState): ResourceState {
  return provider.matchSite ? provider.matchSite(local, remote) : local
}

// The baseline an unfinished push newer than the last-seen record leaves.
function cutPushBaseline(lastSeen: Awaited<ReturnType<typeof readLastSeen>>, snapshot: Snapshot & {unfinished: Unfinished}, remote: ResourceState, readsTrackedOnly: boolean): {expected: ResourceState; since: string} {
  const {readAt = snapshot.createdAt, writes} = snapshot.unfinished
  // A pull landed after that push read the site and before it wrote: the record is the newer
  // observation, the push only adds what it wrote since.
  if (lastSeen?.state && readAt < lastSeen.updatedAt) {
    const expected = expectedAfterCut({...snapshot, beforeState: stateToRecord(lastSeen.state)}, remote)
    return {expected, since: `since this machine last pulled or pushed (${lastSeen.updatedAt})`}
  }

  const expected = expectedAfterCut(snapshot, remote)
  // A push that only reads what it tracks (a rollback: what it restores) says nothing about the
  // other items, so what was recorded of them stands.
  const recorded = readsTrackedOnly ? lastSeen?.state : undefined
  for (const [id, value] of recorded ?? []) {
    if (!Object.hasOwn(snapshot.beforeState, id) && !writes?.includes(id)) expected.set(id, value)
  }

  return {expected, since: `since the push of ${snapshot.createdAt}, which did not finish`}
}
