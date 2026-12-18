import {confirm} from '@inquirer/prompts'
import {Command, Flags} from '@oclif/core'
import {Listr} from 'listr2'
import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {mkdir, realpath, rm, writeFile} from 'node:fs/promises'
import {basename, dirname, join, relative, resolve, sep} from 'node:path'
import pMap from 'p-map'
import {z} from 'zod'

import type {EnvironmentConfig} from '../types/config.js'
import type {ResourceState} from './diff-state.js'

import {configManager} from '../config/project-config.manager.js'
import {type PlannedFile, type PlannedWrite, planPull, type PullPlan, type PullPlanInput} from '../core/pull-plan.js'
import {planRm} from '../core/rm-plan.js'
import {isEnvironmentType} from '../types/environment-type.js'
import {type LoopressLocalConfig, readLocalConfig} from '../utils/loopress-config.js'
import {pluralize} from '../utils/pluralize.js'
import {resolveResourceDir} from '../utils/resource-dirs.js'
import {commandNeedsCapabilities, getCapabilities, missingForCommand, type SiteCapabilities, unsupportedMessage} from './capabilities.js'
import {isCi} from './ci.js'
import {assertLocalTypeMatchesSite, environmentTypeMismatch} from './environment-type.js'
import {activateExclusions} from './exclude.js'
import {listFiles, readOptional} from './file-tree.js'
import {keyedFiles, type OrphanMatcher} from './find-orphaned-files.js'
import {guardProductionPush} from './guard-production-push.js'
import {isInteractive} from './interactive.js'
import {readLastSeen, writeLastSeen} from './last-seen.js'
import {findLocalChanges} from './local-changes.js'
import {errorMessage} from './narrow.js'
import {getResourceStateProvider, type ResourceStateProvider} from './resource-state.js'
import {isAppPasswordStale, rotateAppPassword} from './rotate-app-password.js'
import {sendSiteSnapshot, type SiteContext} from './site-snapshots.js'
import {writeSnapshot} from './snapshot-store.js'
import {withoutSpinner} from './spinner.js'
import {WpClient} from './wp-client.js'

const BASE_FLAGS = z.object({
  'dry-run': z.boolean().optional(),
  env: z.string().optional(),
  overwrite: z.boolean().optional(),
  'production-confirmed': z.boolean().optional(),
  yes: z.boolean().optional(),
})

// oclif types `this.ctor` as the base `typeof Command`: narrowed back to the LoopressCommand it is.
function isLoopressCommandClass(ctor: typeof Command): ctor is typeof LoopressCommand {
  return ctor.prototype instanceof LoopressCommand
}

// Listr's default renderer wraps every label to the terminal width, so a terminal reporting no
// width (columns 0 or undefined, e.g. `script` without a size) renders one letter per line. The
// simple renderer prints plain lines and does not wrap.
export function listrRenderer(silent: boolean): 'default' | 'silent' | 'simple' {
  if (silent) return 'silent'
  return process.stdout.columns > 0 ? 'default' : 'simple'
}

// The pull itself warns about unreadable files.
// How an `rm` reads and removes its item (see removeWithSnapshot).
type RemoveOptions = {
  command?: string
  payload?: (before: ResourceState) => Promise<Record<string, unknown> | undefined>
  provider: ResourceStateProvider
  read?: () => Promise<ResourceState>
  remove: () => Promise<boolean>
  // What to print once deleted, before the undo line.
  removed: string
}

const noWarn = (): void => {/* warned by the pull itself */}

// Said once per process, however many resources an aggregate pull goes through.

export abstract class LoopressCommand extends Command {
  // On every subclass without opt-in. Without it, commands target the "local" environment, so
  // reaching a remote site is always spelled out in the command itself.
  static override baseFlags = {
    env: Flags.string({
      description: 'Target environment by name (default: "local", or the project\'s only environment)',
    }),
  }

  static dryRunFlag = {
    'dry-run': Flags.boolean({char: 'd', description: 'Show what would change without making changes'}),
  }

  // Whether the environment's `exclude` globs in loopress.json apply (lib/exclude.ts): push and
  // diff commands only, never pull.
  static honorsExclude = false
  // The command works from loopress.json alone: no configured project or environment is needed, and
  // `siteConfig` is then undefined when none resolves (like `lps validate`, `lps plugin outdated`).
  static optionalEnvironment = false

  // Opt-in on every pull: without it, a pull refuses to write over uncommitted local changes.
  static overwriteFlag = {
    overwrite: Flags.boolean({
      description: 'Pull even over files with uncommitted changes (Git cannot bring them back), or, outside a Git repository, over any existing file the pull would change or delete',
    }),
  }

  // Set by `lps pull` around its first pass (LoopressCommand.checkPlans): every pull plans, writes
  // nothing, prints nothing, and its refusal is collected here before it stops.
  private static planCheck: undefined | {refusals: string[]}
  // True once that first pass has run: what a later write of this run changes in loopress.json is
  // the run's own, already planned over the file as it was.
  private static planChecked = false
  // Files the first pass planned successfully (a failed read in it plans nothing).
  private static readonly plannedFirstPass = new Set<string>()

  // Opt-in on push, pull, diff and promote: a resource the project uses but the site can't hold
  // (see lib/capabilities.ts) is reported skipped, with a final warning, instead of failing the run.
  static skipUnsupportedFlag = {
    'skip-unsupported': Flags.boolean({
      description: "Skip the resources the project uses but this site can't hold (a missing plugin, a Full resource on Light) instead of failing, and warn about each",
    }),
  }

  static yesFlag = {
    yes: Flags.boolean({char: 'y', description: 'Answer yes to confirmation prompts'}),
  }

  protected dryRun = false

  protected localConfig: LoopressLocalConfig = {}
  // Set by --overwrite: PushCommand.guardOutsideEdits, and the pull plan of every pull.
  protected overwrite = false
  // Set by PushCommand's hidden --production-confirmed, see there.
  protected productionConfirmed = false
  // Every environment of the project, the target included (see environment-urls.ts).
  protected projectEnvironments: EnvironmentConfig[] = []
  protected projectId!: string
  protected siteConfig!: EnvironmentConfig
  protected yes = false
  // Keys to record as last seen once the pull has written its files, per resource.
  // `seenOnly`: keys the site still has, or had, that this pull did not write (a declined orphan
  // removal, a skipped option): kept in the recorded keys for orphan detection, never read back
  // into the state baseline.
  private readonly pendingSeen = new Map<string, {extraStateIds: Set<string>; keys: Set<string>; scope?: string; seenOnly?: Set<string>}>()
  // The `--env` the command ran with, for the undo line of an `rm`.
  private requestedEnv?: string | undefined

  private typeChecked = false

  private wpClient?: WpClient

  // `lps pull`'s first pass: runs `check` with every pull planning only, and returns the refusals
  // they met, so that one refused target stops the run before any target writes.
  protected static async checkPlans(check: (refusals: readonly string[]) => Promise<void>): Promise<void> {
    const refusals: string[] = []
    this.plannedFirstPass.clear()
    LoopressCommand.planCheck = {refusals}
    try {
      await check(refusals)
    } finally {
      LoopressCommand.planCheck = undefined
    }

    LoopressCommand.planChecked = true
  }

  // The write pass of an `lps pull` whose first pass planned every file already.
  protected get alreadyPlanned(): boolean {
    return LoopressCommand.planChecked
  }

  // In the first pass of `lps pull` (checkPlans): plan, write and print nothing.
  protected get planOnly(): boolean {
    return LoopressCommand.planCheck !== undefined
  }

  protected get rootDir(): string {
    return this.localConfig.rootDir ?? '.'
  }

  // Where the site-side snapshots are read and written (see lib/site-snapshots.ts).
  protected get siteSnapshots(): SiteContext {
    return {siteUrl: this.siteConfig.url, warn: (message) => {
        this.warn(message)
      }, wp: this.wp}
  }

  protected get wp(): WpClient {
    if (!this.wpClient) {
      const {appPassword, url} = this.siteConfig
      if (!appPassword) {
        this.error(`No credentials configured for ${url}. Run \`lps project config\` to add them.`)
      }

      this.wpClient = new WpClient(url, appPassword, this.siteConfig)
    }

    return this.wpClient
  }

  // The one apply of every `lps <resource> rm` (core/rm-plan.ts decides): a dry run logs `dryRun`
  // and stops, otherwise the production guard runs, then the refusal (`refusal`, undefined when
  // the resource removes with no prompt outside a TTY) or the confirmation (`question`), then the
  // deletion, between the two reads of a rollback snapshot. A resource only says how to read and
  // remove its item. `removed` in the result: whether `remove` deleted anything.
  protected async applyRm(item: RemoveOptions & {dryRun: string; question: string; refusal: string | undefined}): Promise<{removed: boolean; status: 'aborted' | 'dry-run' | 'success'}> {
    const plan = planRm({dryRun: this.dryRun, interactive: isInteractive(), unattended: item.refusal === undefined ? 'remove' : 'refuse', yes: this.yes})
    if (plan.action === 'dry-run') {
      this.log(item.dryRun)
      return {removed: false, status: 'dry-run'}
    }

    await guardProductionPush({
      dryRun: this.dryRun,
      error: (message) => this.error(message),
      siteConfig: this.siteConfig,
      verb: 'Remove from',
      yes: this.yes,
    })

    if (plan.action === 'refuse') this.error(item.refusal ?? '')

    if (plan.confirm && !(await confirm({default: false, message: item.question}))) {
      this.log('Aborted.')
      return {removed: false, status: 'aborted'}
    }

    if (plan.snapshotFirst) return {removed: await this.removeWithSnapshot(item), status: 'success'}
    const removed = await item.remove()
    if (removed) this.log(item.removed)
    return {removed, status: 'success'}
  }

  // For what relies on type "local": refuses when the site says it is not.
  protected async assertLocalTypeMatchesSite(): Promise<void> {
    try {
      await assertLocalTypeMatchesSite(this.wp, this.siteConfig)
    } catch (error) {
      this.error(errorMessage(error))
    }
  }

  // What the targeted site can do, read once per process (see lib/capabilities.ts).
  protected async capabilities(): Promise<SiteCapabilities> {
    const capabilities = await getCapabilities(this.wp, this.siteConfig.name)
    if (!this.typeChecked) {
      this.typeChecked = true
      this.warnOnEnvironmentTypeMismatch(capabilities)
    }

    return capabilities
  }

  // Records what the site holds after a pull, the baseline of the next push's outside-edits
  // guard and the reference for which local files a later pull may delete. Best effort: a
  // failure only warns, the pull itself is done.
  protected async commitLastSeen(dir: string): Promise<void> {
    if (this.planOnly) {
      this.pendingSeen.clear()
      return
    }

    const rootDir = resolve(process.cwd(), this.rootDir)
    await Promise.all(
      [...this.pendingSeen].map(async ([resource, {extraStateIds, keys, scope, seenOnly}]) => {
        try {
          const state = await this.writtenState(rootDir, resource, dir, {extraStateIds, keys, scope})
          await writeLastSeen(rootDir, resource, this.siteConfig.name, {keys: [...keys, ...(seenOnly ?? [])], state, ...(scope && {scope})})
        } catch (error) {
          this.warn(`Could not record what ${this.siteConfig.url} holds for ${resource}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }),
    )

    this.pendingSeen.clear()
  }

  override async init(): Promise<void> {
    await super.init()

    const {ctor} = this
    const {flags: parsed} = await this.parse({
      args: ctor.args,
      baseFlags: ctor.baseFlags,
      enableJsonFlag: ctor.enableJsonFlag,
      flags: ctor.flags,
      strict: ctor.strict,
    })
    // parse() can't infer flags from a runtime-chosen subclass: read back the base flags it declares.
    const flags = BASE_FLAGS.parse(parsed)

    this.dryRun = Boolean(flags['dry-run'])
    this.yes = Boolean(flags.yes)
    this.overwrite = Boolean(flags.overwrite)
    this.productionConfirmed = Boolean(flags['production-confirmed'])
    this.localConfig = await readLocalConfig()
    this.requestedEnv = flags.env

    if (isLoopressCommandClass(ctor) && ctor.optionalEnvironment && !flags.env) {
      try {
        const resolved = this.resolveEnvironment(flags.env)
        this.siteConfig = resolved.env
        this.projectId = resolved.projectId
      } catch {
        // No usable environment: the command only needs loopress.json.
        return
      }
    } else {
      const resolved = this.resolveEnvironment(flags.env)
      this.siteConfig = resolved.env
      this.projectId = resolved.projectId
    }

    activateExclusions({
      config: this.localConfig,
      cwd: process.cwd(),
      envName: this.siteConfig.name,
      honors: isLoopressCommandClass(ctor) && ctor.honorsExclude,
    })

    await this.maybeAutoRotate()
    await this.assertSiteSupportsResource()
  }

  override log(message?: string, ...args: unknown[]): void {
    if (this.planOnly) return
    super.log(message, ...args)
  }

  // Rotation revokes the old app password, so a copy stored as a CI secret now gets a 401.
  protected logCiRefreshHint(envName: string): void {
    const escaped = envName.replaceAll("'", String.raw`'\''`)
    const name = `'${escaped}'`
    const capture = `cfg=$(lps project export --env ${name})`
    const message = `The CI copy of the "${envName}" credentials is now revoked. Refresh it: \`${capture} && gh secret set LOOPRESS_CONFIG --body "$cfg"\` (GitLab: \`${capture} && glab variable update LOOPRESS_CONFIG "$cfg" --type file\`).`
    // oclif mutes this.log under --json, and MCP always passes --json: stderr keeps the notice visible.
    if (this.jsonEnabled()) process.stderr.write(`${message}\n`)
    else this.log(message)
  }

  protected markPlannedInFirstPass(file: string): void {
    LoopressCommand.plannedFirstPass.add(file)
  }

  // Silent, best-effort: a stale app password still works, so a failed rotation attempt
  // (offline, site down) just tries again on the next command instead of blocking this one.
  // `dryRun` is excluded since rotating writes a new credential, a real side effect a
  // --dry-run run promises not to cause. `Rotate` overrides this to a no-op: its own `run()`
  // already rotates unconditionally, so the background check would only redo the same work.
  // CI is excluded too: rotating revokes the old password, but a runner's config.json (a CI
  // secret copy) is thrown away at the end of the job, so every later run would get a 401.
  protected async maybeAutoRotate(): Promise<void> {
    if (this.dryRun || this.planOnly) return

    const {appPassword} = this.siteConfig
    if (!appPassword || !isAppPasswordStale(this.siteConfig.addedAt)) return

    // Set by `lps promote --dry-run` around its delegated pull: a preview must not revoke anything.
    if (process.env.LOOPRESS_NO_AUTO_ROTATE) return

    if (isCi()) {
      this.warn(
        `The app password for "${this.siteConfig.name}" is older than 90 days. Auto-rotation is skipped in CI, run \`lps project rotate\` where this config.json lives, then update the CI secret.`,
      )
      return
    }

    try {
      const rotated = await rotateAppPassword({...this.siteConfig, appPassword})
      this.siteConfig = rotated
      configManager.setEnvironment(this.projectId, rotated.name, rotated)
      this.logCiRefreshHint(rotated.name)
    } catch {
      // swallowed: see comment above
    }
  }

  // Whether the first pass of `lps pull` planned this file: a write pass that did not plans it itself.
  protected plannedInFirstPass(file: string): boolean {
    return LoopressCommand.plannedFirstPass.has(file)
  }

  // Shared shape of every resource's directory pull, plan then apply (see core/pull-plan.ts for
  // the policy). The resource gives its items, the files each one becomes (path relative to `dir`
  // and content) and its orphan matcher. `dryRunMessage` and `pulledMessage` are fully-formed by
  // the caller (label pluralization varies per resource, e.g. ACF's `type` is a fixed category
  // name, never pluralized), the "[dry-run] Would " prefix and the orphans notice are the only
  // wording this method owns. Returns the orphans it removed (or would) and the ones it kept.
  protected async pullDirectory<T>(
    dir: string,
    items: T[],
    options: {
      // Defaults to false (create only when there's something to write, acf/form's
      // behavior); snippet pull sets this to true, its directory is created unconditionally
      // even with nothing to pull.
      alwaysCreateDir?: boolean
      deferLastSeen?: boolean
      dryRunMessage: string
      // Files outside the item list, written with them (the menu locations).
      extraFiles?: () => Promise<PlannedFile[]>
      files: (item: T) => Array<{content: string | Uint8Array; path: string}> | Promise<Array<{content: string | Uint8Array; path: string}>>
      orphanReason: string
      // The orphan matcher, the keys the site holds and the resource whose last-seen record they
      // become. `scope`: the prefix of the recorded keys this pull covers (`<type>/` for ACF),
      // recorded keys carry it while the files are matched by the bare key.
      orphans: {keep: Set<string>; matcher: OrphanMatcher; resource: string; scope?: string}
      pulledMessage: string
      title: (item: T) => string
    },
  ): Promise<{kept: string[]; orphans: string[]}> {
    const {keep, matcher, resource, scope = ''} = options.orphans
    const rendered = this.dryRun
      ? undefined
      : await Promise.all(items.map(async (item) => (await options.files(item)).map(({content, path}) => ({content: typeof content === 'string' ? Buffer.from(content) : content, path}))))
    const extra = this.dryRun || options.extraFiles === undefined ? [] : await options.extraFiles()
    const plan = await this.planDirectoryPull(dir, {files: rendered && [...rendered.flat(), ...extra], keep, matcher, resource, scope})
    this.logPlanNotes(plan)

    if (this.dryRun) {
      this.log(`[dry-run] ${options.dryRunMessage}`)
      if (plan.orphans.length > 0) {
        this.log(`[dry-run] Would remove ${pluralize(plan.orphans.length, 'local file')} ${options.orphanReason}: ${plan.orphans.join(', ')}`)
      }

      return {kept: plan.kept, orphans: plan.orphans}
    }

    this.refuseOrGoOn(plan)
    if (this.planOnly) return {kept: plan.kept, orphans: plan.orphans}

    if (options.alwaysCreateDir === true || items.length > 0) await mkdir(dir, {recursive: true})
    const changed = new Map(plan.changes.map((change) => [change.path, change]))
    const write = async (path: string) => {
      const change = changed.get(path)
      if (change !== undefined) await writePlanned(dir, change)
    }

    await withoutSpinner(async () => {
      await new Listr(
        items.map((item, index) => ({
          // Typed by what it uses: the wrapper Listr passes depends on the renderer chosen at runtime.
          async task(_ctx: unknown, task: {output: string}) {
            await Promise.all((rendered?.[index] ?? []).map(async ({path}) => write(path)))
            task.output = `Pulled: ${options.title(item)}`
          },
          title: `Pull ${options.title(item)}`,
        })),
        {renderer: listrRenderer(this.jsonEnabled())},
      ).run()
    })

    await Promise.all(extra.map(async ({path}) => write(path)))
    await Promise.all(plan.removals.map(async (path) => rm(join(dir, path), {force: true})))
    const removed = await this.removeOrphanedFiles(dir, plan.orphans, options.orphanReason)
    this.recordPullBaseline(resource, plan.seenKeys, scope, removed ? undefined : plan.orphanKeys)
    if (options.deferLastSeen !== true) await this.commitLastSeen(dir)

    this.log(options.pulledMessage)
    return {kept: plan.kept, orphans: plan.orphans}
  }

  // The apply of a pull that writes a few named files rather than one per item of a list:
  // composer.json, loopress.json, one Global Styles file, the tracked options. Same plan as
  // pullDirectory, a sibling apply because these pulls print their own lines (most have no item
  // list for pullDirectory's task per item) and remove their orphans themselves. Plans, refuses
  // before any write, writes the changed files and the removals, returns the plan: the caller
  // logs what it wrote, removes `plan.orphans` and records its baseline. `only`: the files under
  // `dir` the pull is about (the project root holds far more than composer.json), every file
  // under `dir` by default. `files` left out (a dry run): only the guarded files are listed.
  // `replace`: folders replaced as a whole (a block): a file under one that `files` does not hold
  // is removed. Files whose content is read on demand are fetched and written one at a time.
  protected async pullFiles(
    dir: string,
    pull: {
      files: PlannedFile[] | undefined
      // What the plan's notes call the orphans and unpushed entries ('local block'), 'local file'
      // by default.
      noun?: string
      only?: string[]
      // The tracked files (or folders) with their key, the keys the site holds and the resource
      // whose last-seen record decides which of them are orphans. Left out: no orphans.
      orphans?: {keep: Set<string>; keyed: Array<{file: string; key: string}>; resource: string}
      replace?: string[]
    },
  ): Promise<PullPlan> {
    const plan = await this.planDirectoryPull(dir, {
      files: pull.files,
      scope: '',
      ...(pull.only && {only: pull.only}),
      ...(pull.replace && {replace: pull.replace}),
      ...(pull.orphans && {keep: pull.orphans.keep, keyed: pull.orphans.keyed, resource: pull.orphans.resource}),
    })
    this.logPlanNotes(plan, pull.noun)
    if (this.dryRun) return plan

    this.refuseOrGoOn(plan)
    if (this.planOnly) return plan

    // A replaced folder gets new files, never writes through a link that was there.
    const replaced = (path: string) => pull.replace?.some((folder) => path.startsWith(`${folder}/`)) === true
    await Promise.all(plan.changes.filter(({path}) => replaced(path)).map(async ({path}) => rm(join(dir, path), {force: true})))
    const deferred = plan.changes.filter((change) => 'read' in change)
    await Promise.all(plan.changes.filter((change) => !('read' in change)).map(async (change) => writePlanned(dir, change)))
    await pMap(deferred, async (change) => writePlanned(dir, change), {concurrency: 1})
    await Promise.all(plan.removals.map(async (path) => rm(join(dir, path), {force: true})))
    return plan
  }

  // The keys a pull through pullDirectory wrote, with the scope they carry, for commitLastSeen.
  // `seenOnly`: the orphans whose removal was declined, still recognized as orphans next time.
  protected recordPullBaseline(resource: string, keys: Set<string>, scope: string, seenOnly?: Set<string>): void {
    this.pendingSeen.set(resource, {extraStateIds: new Set(), keys, ...(scope && {scope}), ...(seenOnly && {seenOnly})})
  }

  // Records the keys a pull wrote outside pullDirectory, for commitLastSeen. `seenOnly`: keys it did
  // not write that must stay recorded (see pendingSeen).
  protected recordPulledKeys(resource: string, keys: Iterable<string>, seenOnly?: Iterable<string>): void {
    this.pendingSeen.set(resource, {extraStateIds: new Set(), keys: new Set(keys), ...(seenOnly && {seenOnly: new Set(seenOnly)})})
  }

  // A state id the pull wrote without it being a file key (the menu locations): its written
  // content joins the baseline too.
  protected recordWrittenStateId(resource: string, id: string): void {
    this.pendingSeen.get(resource)?.extraStateIds.add(id)
  }

  // A plan that would change protected files stops the pull before its first write. In the first
  // pass of `lps pull`, the refusal is collected for it too.
  protected refuseOrGoOn(plan: PullPlan): void {
    if (!plan.refused) return
    refusePull(plan.refused, (message) => {
      LoopressCommand.planCheck?.refusals.push(message)
      return this.error(message)
    })
  }

  // Orphan cleanup shared by every pull command (see Push Deletion Rules in the product docs):
  // in a TTY the list is shown and confirmed first (Enter accepts), --yes skips the prompt, and
  // outside a TTY the files are removed with a warning, the behavior scripts relied on before
  // the confirmation existed. Returns false when the removal was declined. An orphan can be a
  // folder (`noun` 'local block'), removed with everything in it.
  protected async removeOrphanedFiles(dir: string, orphans: string[], reason: string, noun = 'local file'): Promise<boolean> {
    if (orphans.length === 0 || this.planOnly) return true

    const description = `${pluralize(orphans.length, noun)} ${reason}: ${orphans.join(', ')}`

    if (!this.yes && isInteractive()) {
      const isProceed = await confirm({default: true, message: `Remove ${description}?`})
      if (!isProceed) {
        this.log(`Kept ${description}`)
        return false
      }
    }

    await Promise.all(orphans.map((file) => rm(join(dir, file), {force: true, recursive: true})))

    // Non-interactive removals (no TTY, CI) keep the original warn so existing
    // scripts that parse stderr or check exit status are not broken. Confirmed
    // interactive removals are intentional, so log() is appropriate.
    if (this.yes || isInteractive()) {
      this.log(`Removed ${description}`)
    } else {
      this.warn(`Removed ${description}`)
    }

    return true
  }

  // Runs the deletion of an `rm` command (`remove`, which returns whether it deleted anything)
  // between two reads of the site's state, and saves them as a rollback snapshot, the same store
  // a push writes to: `lps <command> rollback` then puts the deleted objects back. The state is
  // read before anything is deleted, and the read failing stops the `rm` (rule: nothing is
  // deleted that cannot be undone). `read` overrides the provider's own read for a resource whose
  // read does not cover the object (an untracked option). `payload` is extra snapshot data a
  // custom restore needs (an app's files). Prints the undo line after a deletion.
  protected async removeWithSnapshot(options: RemoveOptions): Promise<boolean> {
    const {provider} = options
    const command = options.command ?? provider.resource
    const dir = resolveResourceDir(provider.dirKind, this.localConfig)
    const warn = (message: string) => {
      this.warn(message)
    }

    const read = options.read ?? (async () => provider.remote(this.wp, warn, dir))

    let beforeState: ResourceState
    let payload: Record<string, unknown> | undefined
    try {
      beforeState = await read()
      payload = await options.payload?.(beforeState)
    } catch (error) {
      this.error(`Could not read the state of ${this.siteConfig.url}, so no snapshot can be saved and nothing was removed: ${errorMessage(error)}`)
    }

    if (!(await options.remove())) return false
    this.log(options.removed)

    // The deletion is done: a failed second read must not cost the snapshot. The state read before
    // stands in for it, a rollback then reports the missing object as a change made since.
    let afterState = beforeState
    try {
      afterState = await read()
    } catch (error) {
      this.warn(`Could not read the state of ${this.siteConfig.url} after the removal: ${errorMessage(error)}`)
    }

    try {
      await writeSnapshot({
        afterState,
        beforeState,
        environment: this.siteConfig.name,
        ...(payload !== undefined && {payload}),
        resource: provider.resource,
        rootDir: resolve(process.cwd(), this.rootDir),
      })
      await sendSiteSnapshot(this.siteSnapshots, {afterState, beforeState, ...(payload !== undefined && {payload}), resource: provider.resource})
    } catch (error) {
      this.warn(`Could not save a rollback snapshot after this removal: ${errorMessage(error)}`)
      return true
    }

    const env = this.requestedEnv ? ` --env ${this.requestedEnv}` : ''
    this.log(`Undo with \`lps ${command} rollback${env}\`.`)
    return true
  }

  protected resolveAcfPath(override?: string): string {
    return resolveResourceDir('acf', this.localConfig, override)
  }

  protected resolveAppsPath(override?: string): string {
    return resolveResourceDir('app', this.localConfig, override)
  }

  protected resolveFormPath(override?: string): string {
    return resolveResourceDir('form', this.localConfig, override)
  }

  protected resolveMenuPath(override?: string): string {
    return resolveResourceDir('menu', this.localConfig, override)
  }

  protected resolveOptionsPath(override?: string): string {
    return resolveResourceDir('option', this.localConfig, override)
  }

  protected resolveSnippetsPath(override?: string): string {
    return resolveResourceDir('snippet', this.localConfig, override)
  }

  protected resolveThemeStylesPath(override?: string): string {
    return resolveResourceDir('theme-style', this.localConfig, override)
  }

  override warn(input: Error | string): Error | string {
    if (this.planOnly) return input
    return super.warn(input)
  }

  // A command on a single kind of resource (`lps hook push`) says what `lps push` says when the
  // site can't hold it, instead of failing on the 404. A site whose capabilities can't be read
  // (too old a plugin, unreachable) lets the command run and report its own error.
  private async assertSiteSupportsResource(): Promise<void> {
    if (!commandNeedsCapabilities(this.id)) return
    let missing
    try {
      missing = missingForCommand(this.id, await this.capabilities())
    } catch {
      return
    }

    if (!missing) return
    const declared = Object.keys(this.localConfig.plugins ?? {})
    this.error(unsupportedMessage(missing, this.siteConfig.name, declared))
  }

  // Environments written before types existed have none: the production guard can't tell what they are.
  private assertTyped(env: EnvironmentConfig): EnvironmentConfig {
    if (!isEnvironmentType(env.type)) {
      this.error(`Environment "${env.name}" has no type. Run \`lps project config\` to set it.`)
    }

    return env
  }

  // The uncommitted files by path relative to `base`, with the name Git gives them. Git reports its
  // root as a real path, `base` may not be (a symlinked directory, a Windows 8.3 short name): both
  // are compared once resolved.
  private async dirtyUnder(base: string, {dirty, root}: {dirty: string[]; root?: string}): Promise<Map<string, string>> {
    if (root === undefined || dirty.length === 0) return new Map()
    const realBase = await realpathThroughAncestor(base)
    const realRoot = await realpath(root).catch(() => root)
    return new Map(dirty.map((name) => [relative(realBase, resolve(realRoot, name)).split(sep).join('/'), name]))
  }

  // What a plan says before it is applied: the local files kept as not on the site yet, the
  // protected files of a dry run, and the orphans kept for their local changes.
  private logPlanNotes(plan: PullPlan, noun = 'local file'): void {
    if (plan.unpushed.length > 0) {
      this.log(`Kept ${pluralize(plan.unpushed.length, noun)} not on the site yet: ${plan.unpushed.join(', ')}`)
    }

    const prefix = this.dryRun ? '[dry-run] Would keep' : 'Kept'
    const why = plan.guarded?.outsideGit === true ? 'not in a Git repository (or git is missing)' : 'uncommitted local changes'
    for (const path of plan.kept) this.log(`${prefix} ${path}: ${why}, run with --overwrite to remove it.`)
    if (!this.dryRun) return

    if (plan.guarded?.outsideGit === true) {
      this.log(`[dry-run] Not in a Git repository (or git is missing): ${pluralize(plan.guarded.names.length, 'existing file')} ${plan.guarded.names.join(', ')}. The pull is refused if it would change or delete them. Pass --overwrite to replace them.`)
    } else if (plan.guarded) {
      this.log(`[dry-run] ${pluralize(plan.guarded.names.length, 'file')} with uncommitted changes: ${plan.guarded.names.join(', ')}. The pull is refused if it would change them. Commit or stash them, or pass --overwrite.`)
    }
  }

  private pickEnvironment(project: {environments: Record<string, EnvironmentConfig>; name: string}, envName: string): EnvironmentConfig {
    const env = project.environments[envName]
    if (!env) {
      this.error(
        `Environment "${envName}" not found in project "${project.name}". Available: ${Object.keys(project.environments).join(', ')}`,
      )
    }

    return this.assertTyped(env)
  }

  // Reads what planPull needs for `dir`: its files, the orphan candidates, the last-seen keys and
  // where Git stands (nothing is protected with --overwrite).
  private async planDirectoryPull(
    dir: string,
    // `only`: the files under `dir` the pull is about, the only ones protected. `keyed`: the orphan
    // candidates when the caller knows them (the tracked options), `matcher` finds them otherwise.
    pull: {files: PlannedFile[] | undefined; keep?: Set<string>; keyed?: Array<{file: string; key: string}>; matcher?: OrphanMatcher; only?: string[]; replace?: string[]; resource?: string; scope: string},
  ): Promise<PullPlan> {
    const base = resolve(dir)
    const relativeToDir = (file: string) => relative(base, file).split(sep).join('/')
    // Every file is listed (protection, orphans), only the ones the plan compares are read.
    const {only} = pull
    const listed = only === undefined
      ? (await listFiles([dir])).map((file) => relativeToDir(file))
      : (await Promise.all(only.map(async (path) => ((await readOptional(join(base, path))) === undefined ? [] : [path])))).flat()
    // A replaced folder: every file under it the pull does not write must go.
    const written = new Set((pull.files ?? []).map(({path}) => path))
    const stale = pull.files === undefined || pull.replace === undefined
      ? []
      : listed.filter((path) => !written.has(path) && pull.replace?.some((folder) => path.startsWith(`${folder}/`))).map((path): PlannedFile => ({content: null, path}))
    const files = pull.files && [...pull.files, ...stale]
    const onDisk = new Map<string, Uint8Array>()
    const onDiskSha256 = new Map<string, string>()
    await Promise.all((files ?? []).filter((file) => !('read' in file)).map(async ({path}) => {
      const content = await readOptional(join(base, path))
      if (content !== undefined) onDisk.set(path, content)
    }))
    // Hashed one at a time, never held: an app can ship hundreds of assets.
    await pMap((files ?? []).filter((file) => 'read' in file), async ({path}) => {
      const sha256 = await sha256Of(join(base, path))
      if (sha256 !== undefined) onDiskSha256.set(path, sha256)
    }, {concurrency: 1})
    const guardedPaths = only === undefined ? [dir] : only.map((path) => join(dir, path))
    const changes = this.overwrite ? {dirty: [], status: 'clean' as const} : findLocalChanges(guardedPaths)
    const git: PullPlanInput['git'] =
      changes.status === 'no-git'
        ? {names: new Map(listed.map((path) => [path, relative(process.cwd(), join(base, path))])), status: 'none'}
        : {dirty: await this.dirtyUnder(base, changes), status: 'repo'}
    const recorded = pull.resource === undefined ? new Set<string>() : ((await readLastSeen(resolve(process.cwd(), this.rootDir), pull.resource, this.siteConfig.name))?.keys ?? new Set<string>())
    return planPull({
      git,
      keep: pull.keep ?? new Set(),
      keyed: pull.keyed ?? (pull.matcher ? await keyedFiles(dir, pull.matcher) : []),
      onDisk,
      onDiskSha256,
      overwrite: this.overwrite,
      scope: pull.scope,
      seen: recorded,
      ...(files && {files}),
    })
  }

  // Order: --env, then the project's default (see getDefaultEnvironment). The project comes from
  // loopress.json when pinned, from `lps project switch` otherwise.
  private resolveEnvironment(envName?: string): {env: EnvironmentConfig; projectId: string} {
    const projectId = this.localConfig.projectId ?? configManager.getCurrentProject()?.id
    if (!projectId) this.error('No project configured. Run `lps project config` first.')

    const project = configManager.getProject(projectId)
    if (!project) {
      this.error(`Project "${projectId}" (from loopress.json) not found. Run \`lps project config\` to configure it.`)
    }

    this.projectEnvironments = Object.values(project.environments)
    const envNames = Object.keys(project.environments)
    if (envNames.length === 0) {
      this.error(`Project "${project.name}" has no environments configured. Run \`lps project config\` to add one.`)
    }

    if (envName) return {env: this.pickEnvironment(project, envName), projectId}

    const env = configManager.getDefaultEnvironment(projectId)
    if (!env) {
      this.error(
        `Project "${project.name}" has no "local" environment, pass --env to pick one. Available: ${envNames.join(', ')}`,
      )
    }

    return {env: this.assertTyped(env), projectId}
  }

  // Warn only, never block: WordPress answers "production" unless WP_ENVIRONMENT_TYPE is set, so a
  // local site configured as "local" usually disagrees.
  private warnOnEnvironmentTypeMismatch({environmentType}: SiteCapabilities): void {
    const mismatch = environmentTypeMismatch(this.siteConfig.name, this.siteConfig.type, environmentType)
    if (mismatch) this.warn(mismatch)
  }

  // The baseline of the push guard after a pull: what the pull wrote, read back from the files
  // with the provider's own `local`, never a second read of the site. A site change between the
  // pull's list read and now must stay visible to the guard. An id the site lists but this pull
  // did not write (excluded, unreadable) keeps its previous baseline, or the site's value on a
  // first record.
  private async writtenState(
    rootDir: string,
    resource: string,
    dir: string,
    pulled: {extraStateIds: Set<string>; keys: Set<string>; scope: string | undefined},
  ): Promise<ResourceState> {
    const provider = getResourceStateProvider(resource)
    const previous = (await readLastSeen(rootDir, resource, this.siteConfig.name))?.state
    // ACF's `dir` is one type's, its provider reads the parent of every type.
    const written = await provider.local(resource === 'acf' ? dirname(dir) : dir, noWarn, this.wp)
    const remote = await provider.remote(this.wp, noWarn, dir)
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
        if (mine !== undefined) return [[id, mine]]
        if (pulledId && emptyIsWritten) return []
        return [[id, previous?.get(id) ?? value]]
      }),
    )
  }
}

// The refusal of a pull whose plan would change protected files (pullDirectory, pullFiles).
function refusePull({names, outsideGit}: {names: string[]; outsideGit: boolean}, error: (message: string) => never): never {
  if (outsideGit) {
    error(`Not in a Git repository (or git is missing), so nothing can bring back what a pull overwrites or deletes. Refusing to pull over ${pluralize(names.length, 'existing file')}: ${names.join(', ')}. Nothing was changed. Pass --overwrite to replace them (outside Git, every pull that brings a change needs it), or run \`git init\` to get an undo.`)
  }

  error(`Refusing to pull over ${pluralize(names.length, 'file')} with uncommitted changes: ${names.join(', ')}. Nothing was changed. Commit or stash them, or pass --overwrite to replace them.`)
}

// Writes one change of a plan: a path can hold '/' (a nested route, invoice-pdf/[order_id].php,
// an app asset), its parent directories are created.
async function writePlanned(dir: string, change: PlannedWrite): Promise<void> {
  const file = join(dir, change.path)
  const content = 'read' in change ? await change.read() : change.content
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content)
}

// The SHA-256 (hex) of a file, read alone. Undefined when there is no file.
async function sha256Of(file: string): Promise<string | undefined> {
  const content = await readOptional(file)
  return content === undefined ? undefined : createHash('sha256').update(content).digest('hex')
}

// The real path of `path`, or when it does not exist (its directory was deleted) of its nearest
// existing ancestor with the missing suffix appended: Git names files by real path.
async function realpathThroughAncestor(path: string): Promise<string> {
  const target = resolve(path)
  try {
    return await realpath(target)
  } catch {
    const parent = dirname(target)
    return parent === target ? target : join(await realpathThroughAncestor(parent), basename(target))
  }
}
