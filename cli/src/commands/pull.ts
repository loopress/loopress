import pMap from 'p-map'

import {serializeLocalConfig} from '../adapters/files/loopress-config.js'
import {projectUses, resolveResourceDir, type ResourceDirKind} from '../adapters/files/resource-dirs.js'
import {integrationFix, type MissingIntegration, missingIntegration, missingModule, type SiteCapabilities, siteRuntime} from '../adapters/wordpress/capabilities.js'
import {LoopressCommand} from '../core/base.js'
import {stdoutToStderr} from '../core/json-delegation.js'
import {globalStylesSkipNote} from '../resources/theme-style/format.js'
import {errorMessage} from '../utils/narrow.js'
import {pluralize} from '../utils/pluralize.js'

// `supportsYes` marks the commands that prompt before deleting orphaned local files and so
// accept `--yes` to skip it. `composer:pull` and `plugin:pull` never delete anything and do
// not define the flag, passing it to them would be a "Nonexistent flag" parse error.
// `needsPlugin`: backed by a third-party plugin (ACF, a form or a snippet plugin) or a Loopress
// Full feature the site may not have. Its own directory tells whether the project uses it at all.
type PullTarget = {commandId: string; label: string; needsPlugin?: ResourceDirKind; supportsYes?: boolean}

type PullTargetResult = {error?: string; label: string; reason?: string; status: 'failed' | 'pulled' | 'skipped'}

type PullResult = {results: PullTargetResult[]}

// Every target writes to its own files (plugins go to loopress.json, composer pull leaves them
// out of composer.json), so the order does not matter: it mirrors `lps push` for familiarity.
const PULL_TARGETS: PullTarget[] = [
  {commandId: 'composer:pull', label: 'composer'},
  {commandId: 'plugin:pull', label: 'plugins'},
  {commandId: 'cpt:pull', label: 'post types', supportsYes: true},
  {commandId: 'taxonomy:pull', label: 'taxonomies', supportsYes: true},
  {commandId: 'meta:pull', label: 'post meta', supportsYes: true},
  {commandId: 'role:pull', label: 'roles', supportsYes: true},
  {commandId: 'acf:pull', label: 'ACF', needsPlugin: 'acf', supportsYes: true},
  {commandId: 'route:pull', label: 'REST routes', needsPlugin: 'route', supportsYes: true},
  {commandId: 'hook:pull', label: 'hooks', needsPlugin: 'hook', supportsYes: true},
  {commandId: 'block:pull', label: 'dynamic blocks', needsPlugin: 'block', supportsYes: true},
  {commandId: 'form:pull', label: 'forms', needsPlugin: 'form', supportsYes: true},
  {commandId: 'pattern:pull', label: 'patterns', needsPlugin: 'pattern', supportsYes: true},
  // Templates and parts have no pull. Global Styles are pulled only once the project tracks them,
  // see globalStylesSkipNote.
  {commandId: 'theme:style:pull', label: 'Global Styles'},
  {commandId: 'menu:pull', label: 'menus', supportsYes: true},
  {commandId: 'option:pull', label: 'options', supportsYes: true},
  {commandId: 'snippet:pull', label: 'snippets', needsPlugin: 'snippet', supportsYes: true},
]

// Why this site can't give the target. Composer has no directory to tell whether the project
// uses it: never pulled from Light, which has nothing to give.
function missingFor(target: PullTarget, capabilities: SiteCapabilities): MissingIntegration | undefined {
  if (target.commandId === 'composer:pull') return missingModule('dependencies', 'Composer files', capabilities)
  return target.needsPlugin === undefined ? undefined : missingIntegration(target.needsPlugin, capabilities)
}

export default class Pull extends LoopressCommand {
  static override description =
    'Pull every tracked resource from WordPress into local files in one run: composer dependencies, plugins, post types, taxonomies, post meta, roles, ACF, REST routes, hooks, dynamic blocks, forms, patterns, Global Styles, menus, options, and snippets'

  static override enableJsonFlag = true
  static override examples = ['$ lps pull', '$ lps pull --env staging', '$ lps pull --dry-run']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
    ...LoopressCommand.skipUnsupportedFlag,
  }

  private failedCount = 0
  // The runtime was just written to loopress.json, which `plugin:pull` rewrites: see buildArgv.
  private ranRuntime = false
  private refusedUnsupported = false
  // Stryker disable next-line BooleanLiteral: always overwritten from the flag at the top of run()
  private skipUnsupported = false
  // What --skip-unsupported held back: the target and why, for the final warning.
  private readonly unsupported: Array<{label: string; missing: MissingIntegration}> = []

  async run(): Promise<PullResult> {
    const {flags} = await this.parse(Pull)
    this.skipUnsupported = flags['skip-unsupported']
    const results: PullTargetResult[] = []

    const capabilities = await this.capabilities()
    // A dry run refuses nothing, --overwrite neither.
    if (!this.dryRun && !this.overwrite) await this.refuseBeforeWriting(capabilities)
    // Before the targets: `plugin:pull` rewrites loopress.json from its own read of it.
    this.ranRuntime = await this.recordRuntime(capabilities)
    await pMap(PULL_TARGETS, async (target) => {
      const skipNote = target.commandId === 'theme:style:pull' ? await this.globalStylesSkipNote() : undefined
      if (skipNote) {
        this.log(`\n→ ${target.label}: ${skipNote}`)
        results.push({label: target.label, status: 'skipped'})
        return
      }

      const unavailable = this.unavailable(target, capabilities)
      if (unavailable) {
        results.push(unavailable)
        return
      }

      this.log(`\n→ Pulling ${target.label}...`)
      try {
        await stdoutToStderr(this.jsonEnabled(), () => this.config.runCommand(target.commandId, this.buildArgv(target)))
        this.log(`✓ ${target.label} pulled`)
        results.push({label: target.label, status: 'pulled'})
      } catch (error) {
        const message = errorMessage(error)
        this.failedCount++
        this.log(`✗ ${target.label} failed: ${message}`)
        results.push({error: message, label: target.label, status: 'failed'})
      }
    }, {concurrency: 1})

    if (this.failedCount > 0) {
      this.warnUnsupported()
      // Each failure's own reason, not just the count: under --json the per-resource lines above
      // never reach stdout, and this message is all an MCP caller or a script gets to see.
      const failures = results.filter((result) => result.status === 'failed').map((result) => `${result.label}: ${result.error}`)
      this.error(`${pluralize(this.failedCount, 'resource')} failed to pull. ${failures.join('; ')}${this.refusedUnsupported ? '. Pass --skip-unsupported to leave the unsupported ones out.' : ''}`)
    }

    this.log('\nAll resources pulled.')
    this.warnUnsupported()
    return {results}
  }

  // `--yes` is forwarded only when the user passed it and the target accepts it: unlike
  // `lps push`, a bare `lps pull` should still prompt before removing local files.
  private buildArgv(target: PullTarget): string[] {
    const argv = ['--env', this.siteConfig.name]
    if (this.dryRun) argv.push('--dry-run')
    if (this.yes && target.supportsYes) argv.push('--yes')
    // Each target plans again and keeps its own rules (an uncommitted orphan is kept). Except
    // `plugin:pull` once the runtime was written to loopress.json: that change is this run's own,
    // and the first pass already planned the plugins over the file as it was.
    if (this.overwrite || (target.commandId === 'plugin:pull' && this.ranRuntime)) argv.push('--overwrite')
    return argv
  }

  // The site unreachable or the theme list refused: let the step run and report it itself.
  private async globalStylesSkipNote(): Promise<string | undefined> {
    try {
      // Stryker disable next-line StringLiteral: 'pull' only differs from any other value for 'push'
      return await globalStylesSkipNote(this.wp, resolveResourceDir('theme-style', this.localConfig), 'pull')
    } catch {
      return undefined
    }
  }

  // Composer has no directory: counted as unused, see missingFor.
  private projectUses(target: PullTarget): boolean {
    return target.needsPlugin !== undefined && projectUses(target.needsPlugin, this.localConfig)
  }

  // The WordPress and PHP minors CI should test on: only a production environment is the reference.
  // A plugin too old to send them leaves what is there. Planned like a pull: an uncommitted
  // loopress.json it would change is refused. Returns whether it wrote loopress.json.
  private async recordRuntime(capabilities: SiteCapabilities): Promise<boolean> {
    if (this.siteConfig.type !== 'production') return false
    const runtime = siteRuntime(capabilities)
    if (!runtime) {
      this.log('\n→ runtime: this plugin does not report its WordPress and PHP versions, loopress.json left as is')
      return false
    }

    const current = this.localConfig.runtime
    if (current?.wordpress === runtime.wordpress && current.php === runtime.php) return false
    const summary = `WordPress ${runtime.wordpress}, PHP ${runtime.php}`
    if (this.dryRun) {
      this.log(`\n→ [dry-run] Would write runtime (${summary}) to loopress.json`)
      return false
    }

    const plan = await this.pullFiles(process.cwd(), {files: [{content: serializeLocalConfig({...this.localConfig, runtime}), path: 'loopress.json'}], only: ['loopress.json']})
    if (this.planOnly) return false
    this.localConfig = {...this.localConfig, runtime}
    this.log(`\n→ Wrote runtime (${summary}) to loopress.json`)
    return plan.changes.length > 0
  }

  // Every target plans before any of them writes (rule 6): a first pass runs each one with no
  // write and no output (LoopressCommand.checkPlans), and a refusal in any of them stops the run
  // here. Each target's plan stays in its own command, so this pass reads the site once more
  // rather than holding every plan at once.
  private async refuseBeforeWriting(capabilities: SiteCapabilities): Promise<void> {
    const refused: string[] = []
    const {exitCode} = process
    await LoopressCommand.checkPlans(async (refusals) => {
      const check = async (label: string, step: () => Promise<unknown>) => {
        const before = refusals.length
        try {
          await step()
        } catch {
          // Anything but a refusal: the second pass runs the target again and reports it.
        }

        refused.push(...refusals.slice(before).map((message) => `${label}: ${message}`))
      }

      await check('runtime', async () => this.recordRuntime(capabilities))
      await pMap(PULL_TARGETS, async (target) => {
        if (missingFor(target, capabilities) !== undefined) return
        if (target.commandId === 'theme:style:pull' && (await this.globalStylesSkipNote()) !== undefined) return
        await check(target.label, async () => stdoutToStderr(this.jsonEnabled(), () => this.config.runCommand(target.commandId, this.buildArgv(target))))
      }, {concurrency: 1})
    })
    // A target's refusal set it: this run decides its own.
    process.exitCode = exitCode
    if (refused.length > 0) this.error(refused.join('\n'))
  }

  // A site without ACF (or a form or snippet plugin) is the common case, not a failure, as
  // long as the project doesn't use that resource: a vanilla site must pull, and a promote
  // must not stop on it. A project that does use it still fails, without asking the site.
  // Same for a Loopress Full feature on Light.
  private unavailable(target: PullTarget, capabilities: SiteCapabilities): PullTargetResult | undefined {
    const missing = missingFor(target, capabilities)
    if (!missing) return undefined
    if (!this.projectUses(target)) {
      this.log(`\n→ ${target.label}: ${missing.needsFull ? missing.reason : 'not configured'}, skipped`)
      return {label: target.label, status: 'skipped'}
    }

    if (this.skipUnsupported) {
      this.unsupported.push({label: target.label, missing})
      this.log(`\n→ ${target.label}: ${missing.reason}, skipped (--skip-unsupported)`)
      return {label: target.label, reason: `${missing.reason} on ${this.siteConfig.name}`, status: 'skipped'}
    }

    this.failedCount++
    this.refusedUnsupported = true
    const error = `${missing.reason} on ${this.siteConfig.name}`
    this.log(`\n✗ ${target.label} failed: ${error}. Pass --skip-unsupported to leave it out.`)
    return {error, label: target.label, status: 'failed'}
  }

  private warnUnsupported(): void {
    if (this.unsupported.length === 0) return
    const declared = Object.keys(this.localConfig.plugins ?? {})
    const lines = this.unsupported.map(({label, missing}) => {
      const fix = integrationFix(missing, declared)
      const fixSentence = fix ? ` ${fix}.` : ''
      return `${label}: ${missing.reason} on ${this.siteConfig.name}.${fixSentence}`
    })
    this.warn(`Skipped with --skip-unsupported, this site can't hold them:\n  ${lines.join('\n  ')}`)
  }
}
