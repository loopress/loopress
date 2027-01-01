import {Command, Flags} from '@oclif/core'
import {z} from 'zod'

import type {SiteContext} from '../adapters/state/site-snapshots.js'
import type {CommandContext} from '../ports/command-context.js'
import type {EnvironmentConfig} from '../types/config.js'
import type {PullPlan} from './pull-plan.js'

import {activateExclusions} from '../adapters/files/exclude.js'
import {type LoopressLocalConfig, readLocalConfig} from '../adapters/files/loopress-config.js'
import {getCapabilities, type SiteCapabilities} from '../adapters/wordpress/capabilities.js'
import {assertLocalTypeMatchesSite, environmentTypeMismatch} from '../adapters/wordpress/environment-type.js'
import {assertSiteSupportsResource, autoRotate, ciRefreshHint, resolveEnvironment} from '../adapters/wordpress/site-connection.js'
import {WpClient} from '../adapters/wordpress/wp-client.js'
import {errorMessage, isRecord} from '../utils/narrow.js'
import {stdoutToStderr} from './json-delegation.js'
import {type DirectoryPullHooks, type DirectoryPullOptions, type FilesPull, type PullApplyContext, pullDirectory, pullFiles, refuseOrGoOn, removeOrphanedFiles} from './pull-apply.js'
import {commitLastSeen, type PendingSeen} from './pull-baseline.js'
import {applyRm, type RemoveOptions, removeWithSnapshot, type RmContext} from './rm-apply.js'
import {addWarnings, cleanWarning, currentWarningSink, warningLine, withWarningSink} from './warnings.js'

const BASE_FLAGS = z.object({
  'dry-run': z.boolean().optional(),
  env: z.string().optional(),
  overwrite: z.boolean().optional(),
  'production-confirmed': z.boolean().optional(),
  'rollback-of': z.string().optional(),
  yes: z.boolean().optional(),
})

// oclif types `this.ctor` as the base `typeof Command`: narrowed back to the LoopressCommand it is.
function isLoopressCommandClass(ctor: typeof Command): ctor is typeof LoopressCommand {
  return ctor.prototype instanceof LoopressCommand
}

export abstract class LoopressCommand extends Command {
  // On every subclass without opt-in. Without it, commands target the "local" environment, so
  // reaching a remote site is always spelled out in the command itself.
  static override baseFlags = {
    env: Flags.string({
      description: 'Environment by name (default: "local", or the project\'s only environment)',
    }),
  }

  static dryRunFlag = {
    'dry-run': Flags.boolean({char: 'd', description: 'Show what would change without making changes'}),
  }

  // Whether the environment's `exclude` globs in loopress.json apply (adapters/files/exclude.ts): push and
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

  // `lps theme child rollback` only: goes on when the child theme it restores answers 500 everywhere (see
  // WpClient). Any other command would read a site without what its child theme registers.
  static skipsBrokenChildTheme = false

  // Opt-in on push, pull and diff: a resource the project uses but the site can't hold
  // (see adapters/wordpress/capabilities.ts) is reported skipped, with a final warning, instead of failing the run.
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
  // The `--env` the command ran with, for the `rm` lines a command suggests.
  protected requestedEnv?: string | undefined
  // Set on the push a rollback runs: the snapshot it restores.
  protected rollbackOf: string | undefined
  protected siteConfig!: EnvironmentConfig
  protected yes = false
  // What warn() said, once each: oclif prints none of it under --json (see toSuccessJson).
  private readonly collectedWarnings = new Set<string>()
  private readonly parentWarningSink = currentWarningSink()
  // Keys to record as last seen once the pull has written its files (see PendingSeen).
  private readonly pendingSeen: PendingSeen = new Map()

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

  // The site client, loopress.json, output and root a split-out function works with
  // (ports/command-context.ts). Built on each call: the command's fields can change in between.
  protected get context(): CommandContext {
    const wp = (): WpClient => this.wp
    return {
      error: (message: string): never => this.error(message),
      localConfig: this.localConfig,
      log: (message: string) => {
        this.log(message)
      },
      rootDir: this.rootDir,
      warn: (message: string) => {
        this.warn(message)
      },
      get wp() {
        return wp()
      },
    }
  }

  // In the first pass of `lps pull` (checkPlans): plan, write and print nothing.
  protected get planOnly(): boolean {
    return LoopressCommand.planCheck !== undefined
  }

  private get pullContext(): DirectoryPullHooks & PullApplyContext {
    const envName = (): string => this.siteConfig.name
    return {
      commitLastSeen: async (dir: string) => this.commitLastSeen(dir),
      dryRun: this.dryRun,
      get envName() {
        return envName()
      },
      jsonEnabled: () => this.jsonEnabled(),
      log: (message: string) => {
        this.log(message)
      },
      overwrite: this.overwrite,
      planOnly: this.planOnly,
      recordPullBaseline: (resource: string, keys: Set<string>, scope: string, seenOnly?: Set<string>) => {
        this.recordPullBaseline(resource, keys, scope, seenOnly)
      },
      refuse: (message: string) => {
        LoopressCommand.planCheck?.refusals.push(message)
        return this.error(message)
      },
      removeOrphanedFiles: async (dir: string, orphans: string[], reason: string) => this.removeOrphanedFiles(dir, orphans, reason),
      rootDir: this.rootDir,
      warn: (message: string) => {
        this.warn(message)
      },
      yes: this.yes,
    }
  }

  private get rmContext(): RmContext {
    return Object.assign(this.context, {
      dryRun: this.dryRun,
      requestedEnv: this.requestedEnv,
      siteConfig: this.siteConfig,
      siteSnapshots: (): SiteContext => this.siteSnapshots,
      yes: this.yes,
    })
  }

  protected get rootDir(): string {
    return this.localConfig.rootDir ?? '.'
  }

  // Where the site-side snapshots are read and written (see adapters/state/site-snapshots.ts).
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

      const {ctor} = this
      const onChildThemeSkip = isLoopressCommandClass(ctor) && ctor.skipsBrokenChildTheme
        ? () => {
            this.warn(`${url} answers 500 with its child theme loaded, most likely a PHP fatal error in its functions.php. Going on without loading the child theme.`)
          }
        : undefined
      this.wpClient = new WpClient(url, appPassword, this.siteConfig, onChildThemeSkip)
    }

    return this.wpClient
  }

  // See core/rm-apply.ts.
  protected async applyRm(item: RemoveOptions & {dryRun: string; question: string; refusal: string | undefined}): Promise<{removed: boolean; status: 'aborted' | 'dry-run' | 'success'}> {
    return applyRm(this.rmContext, item)
  }

  // For what relies on type "local": refuses when the site says it is not.
  protected async assertLocalTypeMatchesSite(): Promise<void> {
    try {
      await assertLocalTypeMatchesSite(this.wp, this.siteConfig)
    } catch (error) {
      this.error(errorMessage(error))
    }
  }

  // What the targeted site can do, read once per process (see adapters/wordpress/capabilities.ts).
  protected async capabilities(): Promise<SiteCapabilities> {
    const capabilities = await getCapabilities(this.wp, this.siteConfig.name)
    if (!this.typeChecked) {
      this.typeChecked = true
      this.warnOnEnvironmentTypeMismatch(capabilities)
    }

    return capabilities
  }

  // Keeps a warning for the JSON output, without printing it: for a message the terminal already
  // shows another way (a task's own line).
  protected collectWarning(message: string): void {
    if (this.planOnly) return
    const warning = cleanWarning(message)
    if (warning === '' || this.collectedWarnings.has(warning)) return
    this.collectedWarnings.add(warning)
    this.parentWarningSink?.(warning)
  }

  // See core/pull-baseline.ts. The first pass of `lps pull` records nothing.
  protected async commitLastSeen(dir: string): Promise<void> {
    if (this.planOnly) {
      this.pendingSeen.clear()
      return
    }

    await commitLastSeen(Object.assign(this.context, {envName: this.siteConfig.name, siteUrl: this.siteConfig.url}), this.pendingSeen, dir)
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
    this.rollbackOf = flags['rollback-of']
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
    await assertSiteSupportsResource({
      capabilities: async () => this.capabilities(),
      commandId: this.id,
      declaredPlugins: Object.keys(this.localConfig.plugins ?? {}),
      envName: this.siteConfig.name,
      error: (message) => this.error(message),
    })
  }

  override log(message?: string, ...args: unknown[]): void {
    if (this.planOnly) return
    super.log(message, ...args)
  }

  // Rotation revokes the old app password, so a copy stored as a CI secret now gets a 401.
  protected logCiRefreshHint(envName: string): void {
    const message = ciRefreshHint(envName)
    // oclif mutes this.log under --json, and MCP always passes --json: stderr keeps the notice visible.
    if (this.jsonEnabled()) process.stderr.write(`${message}\n`)
    else this.log(message)
  }

  protected markPlannedInFirstPass(file: string): void {
    LoopressCommand.plannedFirstPass.add(file)
  }

  // See autoRotate in adapters/wordpress/site-connection.ts. `Rotate` overrides this to a no-op: its own `run()`
  // already rotates unconditionally, so the background check would only redo the same work.
  protected async maybeAutoRotate(): Promise<void> {
    await autoRotate({
      notice: (envName) => {
        this.logCiRefreshHint(envName)
      },
      projectId: this.projectId,
      rotated: (env) => {
        this.siteConfig = env
      },
      siteConfig: this.siteConfig,
      skip: this.dryRun || this.planOnly,
      warn: (message) => {
        this.warn(message)
      },
    })
  }

  // Whether the first pass of `lps pull` planned this file: a write pass that did not plans it itself.
  protected plannedInFirstPass(file: string): boolean {
    return LoopressCommand.plannedFirstPass.has(file)
  }

  // See core/pull-apply.ts.
  protected async pullDirectory<T>(dir: string, items: T[], options: DirectoryPullOptions<T>): Promise<{kept: string[]; orphans: string[]}> {
    return pullDirectory(this.pullContext, dir, items, options)
  }

  // See core/pull-apply.ts.
  protected async pullFiles(dir: string, pull: FilesPull): Promise<PullPlan> {
    return pullFiles(this.pullContext, dir, pull)
  }

  // The keys a pull through pullDirectory wrote, with the scope they carry, for commitLastSeen.
  // `seenOnly`: the orphans whose removal was declined, still recognized as orphans next time.
  protected recordPullBaseline(resource: string, keys: Set<string>, scope: string, seenOnly?: Set<string>): void {
    this.pendingSeen.set(resource, {extraStateIds: new Set(), keys, ...(scope && {scope}), ...(seenOnly && {seenOnly})})
  }

  // Records the keys a pull wrote outside pullDirectory, for commitLastSeen. `seenOnly`: keys it did
  // not write that must stay recorded (see PendingSeen).
  protected recordPulledKeys(resource: string, keys: Iterable<string>, seenOnly?: Iterable<string>): void {
    this.pendingSeen.set(resource, {extraStateIds: new Set(), keys: new Set(keys), ...(seenOnly && {seenOnly: new Set(seenOnly)})})
  }

  // A field the pull kept as the file had it: the baseline records what the site holds instead.
  protected recordReadState(resource: string, id: string, fields: Record<string, unknown>): void {
    const pending = this.pendingSeen.get(resource)
    if (!pending) return
    pending.asRead ??= new Map()
    pending.asRead.set(id, fields)
  }

  // A state id the pull wrote without it being a file key (the menu locations): its written
  // content joins the baseline too.
  protected recordWrittenStateId(resource: string, id: string): void {
    this.pendingSeen.get(resource)?.extraStateIds.add(id)
  }

  // A plan that would change protected files stops the pull before its first write. In the first
  // pass of `lps pull`, the refusal is collected for it too.
  protected refuseOrGoOn(plan: PullPlan): void {
    refuseOrGoOn(this.pullContext, plan)
  }

  // See core/pull-apply.ts.
  protected async removeOrphanedFiles(dir: string, orphans: string[], reason: string, noun = 'local file'): Promise<boolean> {
    return removeOrphanedFiles(this.pullContext, dir, orphans, {noun, reason})
  }

  // See core/rm-apply.ts.
  protected async removeWithSnapshot(options: RemoveOptions): Promise<boolean> {
    return removeWithSnapshot(this.rmContext, options)
  }

  // Runs another command as a step of this one: under --json its output goes to stderr, and its
  // warnings join this command's, after `label` when several steps need telling apart.
  protected async runStep(commandId: string, argv: string[], label?: string): Promise<unknown> {
    return withWarningSink(
      (warning) => {
        this.collectWarning(label === undefined ? warning : `${label}: ${warning}`)
      },
      async () => stdoutToStderr(this.jsonEnabled(), async () => this.config.runCommand(commandId, argv)),
    )
  }

  // oclif copies every property of an error into the JSON. A usage error (a missing argument, an
  // unknown flag) holds its whole parser context there, the command manifest included: over 1 MB.
  protected override toErrorJson(error: unknown): unknown {
    const json: unknown = super.toErrorJson(error)
    if (!isRecord(json) || !isRecord(json.error) || !('parse' in json.error)) return this.withWarnings(json)
    const {message, name, oclif} = json.error
    return this.withWarnings({...json, error: {message, name, oclif}})
  }

  protected override toSuccessJson(result: unknown): unknown {
    return this.withWarnings(super.toSuccessJson(result))
  }

  override warn(input: Error | string): Error | string {
    if (this.planOnly) return input
    this.collectWarning(errorMessage(input))
    return super.warn(input)
  }

  // See adapters/wordpress/site-connection.ts.
  private resolveEnvironment(envName?: string): {env: EnvironmentConfig; projectId: string} {
    return resolveEnvironment({
      environments: (environments) => {
        this.projectEnvironments = environments
      },
      envName,
      error: (message) => this.error(message),
      pinnedProjectId: this.localConfig.projectId,
    })
  }

  // Warn only, never block: WordPress answers "production" unless WP_ENVIRONMENT_TYPE is set, so a
  // local site configured as "local" usually disagrees.
  private warnOnEnvironmentTypeMismatch({environmentType}: SiteCapabilities): void {
    const mismatch = environmentTypeMismatch(this.siteConfig.name, this.siteConfig.type, environmentType)
    if (mismatch) this.warn(mismatch)
  }

  // A list result cannot carry a key: its warnings go to stderr, stdout stays the list alone.
  private withWarnings(json: unknown): unknown {
    const {json: output, rest} = addWarnings(json, [...this.collectedWarnings])
    for (const warning of rest) process.stderr.write(warningLine(warning))
    return output
  }
}
