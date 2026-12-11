import {LoopressCommand} from '../../lib/base.js'
import {stdoutToStderr} from '../../lib/json-delegation.js'
import {errorMessage} from '../../lib/narrow.js'
import {inSequence} from '../../utils/in-sequence.js'
import {pluralize} from '../../utils/pluralize.js'
import {activeThemeStylesNote} from '../../utils/theme-styles-format.js'

type PullTargetResult = {error?: string; label: string; note?: string; status: 'failed' | 'pulled' | 'skipped'}

type PullResult = {results: PullTargetResult[]}

// Templates and parts have no pull: the child theme is written from the project, never read back.
const PULL_TARGETS = [
  {commandId: 'theme:version:pull', label: 'theme versions'},
  {commandId: 'theme:style:pull', label: 'Global Styles'},
]

export default class Pull extends LoopressCommand {
  static override description = 'Pull everything theme related from WordPress: theme versions into loopress.json, then Global Styles into a local file'
  static override enableJsonFlag = true
  static override examples = ['$ lps theme pull', '$ lps theme pull --env staging', '$ lps theme pull --dry-run']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
  }

  async run(): Promise<PullResult> {
    const argv = ['--env', this.siteConfig.name]
    if (this.dryRun) argv.push('--dry-run')
    if (this.overwrite) argv.push('--overwrite')

    const results: PullTargetResult[] = []
    await inSequence(PULL_TARGETS, async (target) => {
      const note = target.commandId === 'theme:style:pull' ? await this.stylesNote() : undefined
      if (note) {
        this.log(`\n→ ${target.label}: ${note}`)
        results.push({label: target.label, note, status: 'skipped'})
        return
      }

      this.log(`\n→ Pulling ${target.label}...`)
      try {
        await stdoutToStderr(this.jsonEnabled(), () => this.config.runCommand(target.commandId, argv))
        this.log(`✓ ${target.label} pulled`)
        results.push({label: target.label, status: 'pulled'})
      } catch (error) {
        const message = errorMessage(error)
        this.log(`✗ ${target.label} failed: ${message}`)
        results.push({error: message, label: target.label, status: 'failed'})
      }
    })

    const failures = results.filter((result) => result.status === 'failed')
    if (failures.length > 0) {
      const reasons = failures.map((result) => `${result.label}: ${result.error}`)
      this.error(`${pluralize(failures.length, 'theme resource')} failed to pull. ${reasons.join('; ')}`)
    }

    return {results}
  }

  // A classic theme has no Global Styles to pull. The site unreachable: let the step report it.
  private async stylesNote(): Promise<string | undefined> {
    try {
      return await activeThemeStylesNote(this.wp, [], 'pull')
    } catch {
      return undefined
    }
  }
}
