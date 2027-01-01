import {existsSync} from 'node:fs'
import {resolve} from 'node:path'
import pMap from 'p-map'

import {resolveResourceDir} from '../adapters/files/resource-dirs.js'
import {LoopressCommand} from '../core/base.js'
import {guardProductionPush} from '../core/guard-production-push.js'
import {seenKeys} from '../core/left-on-site.js'
import {PruneRefusedError} from '../core/php-files-command.js'
import {gitStateBeforePush, postDeployment, PushCommand, startDeploymentCollector, stopDeploymentCollector} from '../core/push-command.js'
import {PUSH_TARGETS, type PushTarget, refusalMessage, type SiteStep, siteSteps, type Skip, unsupportedLine} from '../core/push-site-steps.js'
import {parseSelectionFlag, selectionFlags, selectResources} from '../core/resource-selection.js'
import {assertNoWpackagist} from '../resources/dependencies/composer.js'
import {globalStylesSkipNote} from '../resources/theme-style/format.js'
import {errorMessage, isRecord} from '../utils/narrow.js'

// `result`: the step's own JSON result, e.g. a dry run's per-item `changes`.
type PushTargetResult = {error?: string; label: string; reason?: string; result?: unknown; status: 'failed' | 'pushed' | 'skipped'}

type PushResult = {results: PushTargetResult[]}

const PUSH_IDS = PUSH_TARGETS.map((target) => target.id)

// The additive pushes that name what they leave on the site.
const KEPT_WHEN_EMPTIED = new Set(['acf', 'block', 'cpt', 'form', 'menu', 'meta', 'page', 'pattern', 'role', 'snippet', 'taxonomy'].map((id) => `${id}:push`))

// A dry run's step whose every item the site already holds: the real push would write nothing.
// A step that lists no change could not compare: it counts as one that would push.
function wouldWriteNothing(result: unknown): boolean {
  if (!isRecord(result) || result.activates !== undefined || result.rewrites === true) return false
  if (result.status === 'clean') return true
  // A pruning push deletes files that no listed change shows.
  if (Array.isArray(result.pruned) && result.pruned.length > 0) return false
  const changes: unknown[] = isRecord(result.changes) ? Object.values(result.changes).flat() : [result.changes].flat()
  return changes.length > 0 && changes.every((change) => isRecord(change) && change.status === 'unchanged')
}

export default class Push extends LoopressCommand {
  static override description =
    'Push every local resource to WordPress'

  static override enableJsonFlag = true
  static override examples = ['$ lps push', '$ lps push --env staging', '$ lps push --dry-run', '$ lps push --only acf,page', '$ lps push --skip plugin --skip composer']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.yesFlag,
    ...selectionFlags('push', PUSH_IDS),
    ...LoopressCommand.skipUnsupportedFlag,
    overwrite: PushCommand.baseFlags.overwrite,
  }

  // Stryker disable next-line BooleanLiteral: always overwritten from the flag at the top of run()
  private skipUnsupported = false
  // What --skip-unsupported held back, for the final warning.
  private readonly unsupported: string[] = []

  async run(): Promise<PushResult> {
    await this.guardProductionPush()
    // Before the first step: the steps write in the project, and the run sends one record.
    const git = this.dryRun ? undefined : gitStateBeforePush(this.siteConfig)

    const {flags} = await this.parse(Push)
    this.skipUnsupported = flags['skip-unsupported']
    const skipFlag = parseSelectionFlag(flags.skip, 'skip', PUSH_IDS, (message) => this.error(message))
    const selected = new Set(selectResources(PUSH_IDS, parseSelectionFlag(flags.only, 'only', PUSH_IDS, (message) => this.error(message)), skipFlag))
    const argv = this.buildArgv()
    const results: PushTargetResult[] = []

    const skips = await this.skippedTargets(selected)

    // The steps run in process and would each post their own record: collect, and post once.
    const collected = startDeploymentCollector()
    const record = async (status: 'failure' | 'success'): Promise<void> => {
      stopDeploymentCollector()
      if (this.dryRun) return
      const steps = results.map((result, index) => ({command: PUSH_TARGETS[index]?.commandId ?? '', status: result.status}))
      await postDeployment(this.siteConfig, {command: 'push', status, steps, url: this.siteConfig.url, ...(collected.plugins && {plugins: collected.plugins})}, git)
    }

    const refused: string[] = []
    // In order, stopping at the first failure: later targets depend on earlier ones.
    await pMap(PUSH_TARGETS, async (target) => {
      const skip = skips.get(target.commandId)
      if (skip) {
        this.log(`\n→ ${target.label}: ${skip.note}`)
        results.push({label: target.label, ...(skip.reason && {reason: skip.reason}), status: skip.status})
        return
      }

      this.log(`\n→ Pushing ${target.label}...`)
      try {
        const result = await this.runStep(target.commandId, argv, target.label)
        const dryRunNote = wouldWriteNothing(result) ? `✓ ${target.label}: nothing to push` : `✓ ${target.label} would push`
        this.log(this.dryRun ? dryRunNote : `✓ ${target.label} pushed`)
        results.push({label: target.label, result, status: 'pushed'})
      } catch (error) {
        const message = appBuildHintForPush(forceHintForPush(errorMessage(error), target.commandId), target.commandId)
        this.log(`✗ ${target.label} failed: ${message}`)
        results.push({error: message, label: target.label, status: 'failed'})
        // The prune guard changed nothing on the site: carry on, report the step at the end.
        if (error instanceof PruneRefusedError) {
          refused.push(`${target.label}: ${message}`)
          return
        }

        // Stop here: later targets depend on earlier ones (hooks use what composer installs,
        // pages need their templates), so pushing them anyway can ship a silently broken site.
        const skippedNote = this.notAttemptedNote(target, skips)
        this.warnUnsupported()
        await record('failure')
        this.error(`${target.label} failed to push: ${message.endsWith('.') ? message.slice(0, -1) : message}.${this.alreadyDoneNote(results)}${skippedNote}`)
      }
    }, {concurrency: 1})

    if (refused.length > 0) {
      this.warnUnsupported()
      await record('failure')
      this.error(this.refusedMessage(refused))
    }

    // Every step that ran found the site already holding its files: nothing was written.
    const steps = results.filter((result) => result.status === 'pushed')
    const ran = steps.length
    const wouldPush = this.dryRun ? steps.filter((step) => !wouldWriteNothing(step.result)).map((step) => step.label) : []
    const inSync = ran > 0 && (this.dryRun ? wouldPush.length === 0 : collected.inSync === ran)
    await record('success')
    const narrowed = selected.size < PUSH_IDS.length
    // --skip-unsupported held some back: nothing was compared for them, so no claim covers them.
    const partial = this.unsupported.length > 0
    let done = this.doneMessage(narrowed)
    if (inSync) done = this.inSyncMessage(narrowed, partial)
    else if (this.dryRun && wouldPush.length < ran) {
      let rest = narrowed ? 'The other selected resources are in sync, the rest are skipped.' : 'The rest is in sync.'
      if (partial) rest = 'The other checked resources are in sync, the rest are skipped.'
      done = `\nWould push: ${wouldPush.join(', ')}. ${rest}`
    }
    // No step had anything to send: a folder with no resource in it, or the wrong folder.
    else if (ran === 0 && this.unsupported.length === 0) done = '\nNothing to push here.'
    this.log(done)
    this.warnUnsupported()

    return {results}
  }

  // The steps that ran before the one that failed stay on the site: said in the error itself, the
  // only thing `--json` (and the MCP server) prints of a failed run.
  private alreadyDoneNote(results: PushTargetResult[]): string {
    const done = results.filter((result) => result.status === 'pushed').map((result) => result.label)
    return this.dryRun || done.length === 0 ? '' : ` Already pushed, and still on the site: ${done.join(', ')}.`
  }

  // A step the project uses on a site that can't hold it would only fail at its turn, after
  // everything before it was pushed: refuse the whole run upfront, saying how to fix it. An unused
  // one is skipped, saying why when the site lacks it.
  private applySiteSteps(steps: SiteStep[], skips: Map<string, Skip>, declared: string[]): void {
    const blockers: string[] = []
    for (const {commandId, missing, skipUnused, used} of steps) {
      if (used && missing) {
        const line = unsupportedLine(commandId, missing, this.siteConfig.name, declared)
        if (this.skipUnsupported) {
          skips.set(commandId, {note: `${missing.reason}, skipped (--skip-unsupported)`, reason: `${missing.reason} on ${this.siteConfig.name}`, status: 'skipped'})
          this.unsupported.push(line)
        } else blockers.push(line)
      } else if (!used && missing?.needsFull) {
        skips.set(commandId, {note: `${missing.reason}, skipped`, status: 'skipped'})
      } else if (!used && skipUnused) {
        skips.set(commandId, {note: 'not configured, skipped', status: 'skipped'})
      }
    }

    if (blockers.length > 0) this.error(refusalMessage(blockers))
  }

  // This command's own guard already confirmed production once above: steps get
  // --production-confirmed so they skip that prompt, but still ask before uninstalling or pruning
  // anything unless the user passed --yes (like `lps theme push`).
  private buildArgv(): string[] {
    const argv = ['--env', this.siteConfig.name, '--production-confirmed']
    if (this.yes) argv.push('--yes')
    if (this.dryRun) argv.push('--dry-run')
    // Not implied by --yes: overwriting changes made outside Loopress is its own decision.
    if (this.overwrite) argv.push('--overwrite')
    return argv
  }

  private composerJsonPath(): string {
    return resolve(process.cwd(), this.rootDir, 'composer.json')
  }

  // A run narrowed by --only / --skip must not read as a full push. Unused resources skipped
  // on a plain run don't count: that run still pushes everything the project has.
  private doneMessage(narrowed: boolean): string {
    if (narrowed) return this.dryRun ? '\nEvery selected resource would push, the others are skipped.' : '\nSelected resources pushed, the others are skipped.'
    return this.dryRun ? '\nEvery resource would push.' : '\nAll resources pushed.'
  }

  // The site unreachable or the theme list refused: let the step run and report it itself.
  private async globalStylesSkipNote(): Promise<string | undefined> {
    try {
      return await globalStylesSkipNote(this.wp, resolveResourceDir('theme-style', this.localConfig), 'push')
    } catch {
      return undefined
    }
  }

  // Guards once here (shared with PushCommand, core/push-command.ts) rather than once per
  // delegated command.
  private async guardProductionPush(): Promise<void> {
    await guardProductionPush({
      dryRun: this.dryRun,
      error: (message) => this.error(message),
      siteConfig: this.siteConfig,
      yes: this.yes,
    })
  }

  private inSyncMessage(narrowed: boolean, partial: boolean): string {
    if (partial) return '\nNothing to push, every checked resource is in sync, the others are skipped.'
    if (narrowed && this.dryRun) return '\nNothing to push, every selected resource is in sync, the others are skipped.'
    return '\nNothing to push, everything is in sync.'
  }

  // Deleting a resource's last file leaves no directory, but what was pushed from it keeps running
  // on the site: when this machine's last push or pull to this site saw some, the step still runs,
  // to say what it leaves in place.
  private async keepEmptiedSteps(steps: SiteStep[]): Promise<void> {
    await pMap(
      steps.filter((step) => KEPT_WHEN_EMPTIED.has(step.commandId) && !step.used && step.missing === undefined),
      async (step) => {
        step.used = (await seenKeys(this.rootDir, step.commandId.slice(0, -':push'.length), this.siteConfig.name)).size > 0
      },
    )
  }

  private notAttemptedNote(target: PushTarget, skips: Map<string, Skip>): string {
    const skipped = PUSH_TARGETS.slice(PUSH_TARGETS.indexOf(target) + 1)
      .filter((next) => !skips.has(next.commandId))
      .map((next) => next.label)
    return skipped.length > 0 ? ` Not attempted: ${skipped.join(', ')}.` : ''
  }

  private refusedMessage(refused: string[]): string {
    return `The rest was pushed, but ${refused.length === 1 ? 'a step was' : 'some steps were'} refused:\n  ${refused.join('\n  ')}`
  }

  // Unconfigured is not a failure: a project that doesn't manage plugins or composer through
  // Loopress must not stop the run before anything else gets pushed.
  private async skippedTargets(selected: Set<string>): Promise<Map<string, Skip>> {
    const skips = new Map<string, Skip>()
    const isSelected = (commandId: string): boolean => selected.has(PUSH_TARGETS.find((target) => target.commandId === commandId)?.id ?? '')
    const hasComposerJson = existsSync(this.composerJsonPath())
    // composer.json holds the PHP libraries, loopress.json the plugins: a plugin in composer.json is refused.
    // Only when a selected step reads composer.json: `--only snippet` must not fail on it.
    if (hasComposerJson && (isSelected('composer:push') || isSelected('plugin:push'))) await assertNoWpackagist(this.composerJsonPath()).catch((error: unknown) => this.error(errorMessage(error)))
    const declaredPlugins = Object.keys(this.localConfig.plugins ?? {})
    const capabilities = await this.capabilities()
    const allSteps = siteSteps({capabilities, config: this.localConfig, dryRun: this.dryRun, hasComposerJson, pluginPushSelected: isSelected('plugin:push'), skips})
    const steps = allSteps.filter((step) => isSelected(step.commandId))
    await this.keepEmptiedSteps(steps)
    this.applySiteSteps(steps, skips, declaredPlugins)

    const stylesNote = isSelected('theme:style:push') ? await this.globalStylesSkipNote() : undefined
    if (stylesNote) skips.set('theme:style:push', {note: stylesNote, status: 'skipped'})

    for (const target of PUSH_TARGETS) {
      if (!selected.has(target.id)) skips.set(target.commandId, {note: 'not selected, skipped', status: 'skipped'})
    }

    return skips
  }


  private warnUnsupported(): void {
    if (this.unsupported.length > 0) {
      this.warn(`Skipped with --skip-unsupported, this site can't hold them:\n  ${this.unsupported.join('\n  ')}\nResources that depend on them (a page placing a block, code calling a hook) may not work until they are pushed.`)
    }
  }
}

// A failed app build in `lps push` (the step builds like `lps app push`): say how to go on when
// this machine can't build, a CI that builds elsewhere or has no dependencies installed.
function appBuildHintForPush(message: string, commandId: string): string {
  if (commandId !== 'app:push' || !/`[^`]+ run build` failed/u.test(message)) return message
  return `${message}\nInstall the app's dependencies, or pass \`--skip app\` to leave the apps out of this push.`
}

// `lps push` has no --force: a step's "Re-run with --force" names the step's own command instead.
function forceHintForPush(message: string, commandId: string): string {
  const command = `lps ${commandId.replaceAll(':', ' ')} --force`
  const hint = /Re-run with `?--force`?(?:, keeping the other flags you passed(?: \([^)]*\))?)?/u
  return message.replace(hint, () => `Run \`${command}\` instead of \`lps push\`, keeping only the flags that command accepts (such as \`--env\` and \`--dry-run\`, not \`--only\` or \`--skip-unsupported\`)`)
}
