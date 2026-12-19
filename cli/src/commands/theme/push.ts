import {Flags} from '@oclif/core'
import pMap from 'p-map'

import {projectHasChildThemeFiles, resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {LoopressCommand} from '../../core/base.js'
import {guardProductionPush} from '../../core/guard-production-push.js'
import {stdoutToStderr} from '../../core/json-delegation.js'
import {PushCommand} from '../../core/push-command.js'
import {globalStylesSkipNote} from '../../resources/theme-style/format.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

// `result`: the step's own JSON result, e.g. a dry run's per-item `changes`.
type PushTargetResult = {error?: string; label: string; note?: string; result?: unknown; status: 'failed' | 'pushed' | 'skipped'}

type PushResult = {results: PushTargetResult[]}

// The parent theme must be installed before its child theme is written, and Global Styles
// belong to whichever theme is active, so they go last.
const PUSH_TARGETS = [
  {commandId: 'theme:version:push', label: 'theme versions'},
  {commandId: 'theme:child:push', label: 'templates and parts'},
  {commandId: 'theme:style:push', label: 'Global Styles'},
]

export default class Push extends LoopressCommand {
  static override description = 'Push everything theme related to WordPress: theme versions from loopress.json, then block templates and parts, then Global Styles. Switches the active theme only to the Loopress child, when loopress.json sets "activateChildTheme": true.'
  static override enableJsonFlag = true
  static override examples = ['$ lps theme push', '$ lps theme push --env staging', '$ lps theme push --dry-run']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.yesFlag,
    force: Flags.boolean({default: false, description: 'Passed to `lps theme version push`'}),
    overwrite: PushCommand.baseFlags.overwrite,
  }

  async run(): Promise<PushResult> {
    const {flags} = await this.parse(Push)

    // Guarded once here, like `lps push`. Steps get --production-confirmed rather than --yes,
    // so the versions step still asks before uninstalling themes unless the user passed --yes.
    await guardProductionPush({
      dryRun: this.dryRun,
      error: (message) => this.error(message),
      siteConfig: this.siteConfig,
      yes: this.yes,
    })

    // Nothing to install: the versions step would only fail on an empty
    // manifest, which must not fail a templates or styles only project.
    const hasVersions = Object.keys(this.localConfig.themes ?? {}).length > 0
    // Same for templates: without templates, parts or CSS the step would refuse (nothing to push).
    const hasChildTheme = projectHasChildThemeFiles(this.localConfig)
    const targets = PUSH_TARGETS.filter(
      (target) => (hasVersions || target.commandId !== 'theme:version:push') && (hasChildTheme || target.commandId !== 'theme:child:push'),
    )

    const results: PushTargetResult[] = []
    await pMap(targets, async (target) => {
      const argv = ['--env', this.siteConfig.name, '--production-confirmed']
      if (this.yes) argv.push('--yes')
      if (this.dryRun) argv.push('--dry-run')
      // Not implied by --yes, like `lps push`: overwriting changes made outside Loopress is its own decision.
      if (this.overwrite) argv.push('--overwrite')
      if (flags.force && target.commandId === 'theme:version:push') argv.push('--force')

      const note = target.commandId === 'theme:style:push' ? await this.stylesNote() : undefined
      if (note) {
        this.log(`\n→ ${target.label}: ${note}`)
        results.push({label: target.label, note, status: 'skipped'})
        return
      }

      this.log(`\n→ Pushing ${target.label}...`)
      try {
        const result = await stdoutToStderr(this.jsonEnabled(), () => this.config.runCommand(target.commandId, argv))
        this.log(`✓ ${target.label} pushed`)
        results.push({label: target.label, result, status: 'pushed'})
      } catch (error) {
        const message = errorMessage(error)
        this.log(`✗ ${target.label} failed: ${message}`)
        results.push({error: message, label: target.label, status: 'failed'})
      }
    }, {concurrency: 1})

    const failures = results.filter((result) => result.status === 'failed')
    if (failures.length > 0) {
      const reasons = failures.map((result) => `${result.label}: ${result.error}`)
      this.error(`${pluralize(failures.length, 'theme resource')} failed to push. ${reasons.join('; ')}`)
    }

    return {results}
  }

  // No tracked Global Styles file for the active theme (or a classic theme): skipped, as `lps push` does.
  private async stylesNote(): Promise<string | undefined> {
    try {
      return await globalStylesSkipNote(this.wp, resolveResourceDir('theme-style', this.localConfig), 'push')
    } catch {
      return undefined
    }
  }
}
