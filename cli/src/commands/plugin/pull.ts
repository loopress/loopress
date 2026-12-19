import {checkbox} from '@inquirer/prompts'
import {Flags} from '@oclif/core'

import type {InstalledPlugin, PluginManifest, WpNativePlugin} from '../../types/plugin.js'

import {serializeLocalConfig} from '../../adapters/files/loopress-config.js'
import {isInteractive} from '../../adapters/prompts/interactive.js'
import {LoopressCommand} from '../../core/base.js'
import {mergePluginManifest, type MergeResult, parseInstalledPlugins} from '../../resources/dependencies/plugins.js'

type PullResult = MergeResult & {
  status: 'dry-run' | 'success'
  // Installed on the site but not tracked by this project (left unticked, or no terminal to ask).
  untracked: string[]
}

export default class Pull extends LoopressCommand {
  static override description =
    'Pull installed plugins from WordPress into loopress.json, pinned to their live versions. ' +
    'Plugins already tracked are refreshed; new ones are offered as a list to tick, so plugins that only belong ' +
    'on this environment (cache, security, backups) stay out of the project.'

  static override enableJsonFlag = true

  static override examples = ['$ lps plugin pull', '$ lps plugin pull --env production --plugin query-monitor']
  // The plugins ticked in the first pass of `lps pull`, for its pass that writes.
  private static firstPassPicks: string[] | undefined
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
    plugin: Flags.string({
      description: 'Start tracking this installed plugin too, without asking (repeatable)',
      multiple: true,
    }),
  }

  async run(): Promise<PullResult> {
    const {flags} = await this.parse(Pull)
    const {url} = this.siteConfig

    this.log(`Pulling plugins from ${url}`)

    const raw = await this.wp.get<WpNativePlugin[]>('wp/v2/plugins')
    const declared = new Set(Object.keys(this.localConfig.plugins ?? {}))

    const all = parseInstalledPlugins(raw)
    const selected = await this.selectPlugins(all, declared, flags.plugin ?? [], flags.yes)
    const installed = all.filter((p) => selected.has(p.slug))
    const untracked = all.filter((p) => !selected.has(p.slug)).map((p) => p.slug)
    if (untracked.length > 0) {
      this.log(`  - Not tracked: ${untracked.join(', ')} (add one with \`lps plugin pull --plugin <slug>\`)`)
    }

    // Pin every plugin to the version actually running on the site, and record the inactive ones
    // as such so a later `plugin push` doesn't switch them on. Always loopress.json, even when a
    // composer.json exists: it holds libraries, the site describes its plugins here.
    const pins: PluginManifest = Object.fromEntries(
      installed.map((p) => [p.slug, p.active ? p.version : {active: false, version: p.version}]),
    )

    const {added, merged, updated} = mergePluginManifest(this.localConfig.plugins ?? {}, pins)

    // Nothing installed and nothing tracked: no empty `"plugins": {}` in loopress.json.
    if (Object.keys(merged).length === 0 && this.localConfig.plugins === undefined) {
      this.log('No plugins to track, loopress.json left as is')
      return {added, merged, status: 'success', untracked, updated}
    }

    if (this.dryRun) {
      await this.pullFiles(process.cwd(), {files: undefined, only: ['loopress.json']})
      this.log(`[dry-run] Would write ${Object.keys(merged).length} plugins to loopress.json`)
      if (added.length > 0) this.log(`  + ${added.join(', ')}`)
      for (const u of updated) this.log(`  ~ ${u.slug} (${u.from} → ${u.to})`)

      return {added, merged, status: 'dry-run', untracked, updated}
    }

    // Nothing new: loopress.json keeps its bytes (a rewrite could only reorder or reformat it).
    if (this.localConfig.plugins !== undefined && added.length === 0 && updated.length === 0) {
      this.log('loopress.json already lists these plugins, left as is')
      return {added, merged, status: 'success', untracked, updated}
    }

    await this.pullFiles(process.cwd(), {files: [{content: serializeLocalConfig({...this.localConfig, plugins: merged}), path: 'loopress.json'}], only: ['loopress.json']})

    this.log(`Wrote ${Object.keys(merged).length} plugins to loopress.json`)
    if (added.length > 0) this.log(`  + Added: ${added.join(', ')}`)
    for (const u of updated) this.log(`  ~ Updated: ${u.slug} ${u.from} → ${u.to}`)

    return {added, merged, status: 'success', untracked, updated}
  }

  // Plugins already tracked are always refreshed, plus any --plugin. Every other installed plugin
  // is offered unticked, so a second pull from production never brings Wordfence back on its
  // own. With nobody to ask (--yes, --json, CI, the MCP server), only those two sets count:
  // "track everything" would bring the same problem back silently.
  private async selectPlugins(
    installed: InstalledPlugin[],
    declared: Set<string>,
    requested: string[],
    yes: boolean,
  ): Promise<Set<string>> {
    const slugs = new Set(installed.map((p) => p.slug))
    for (const slug of requested) {
      if (!slugs.has(slug)) this.warn(`--plugin ${slug}: not installed on this environment, skipped.`)
    }

    const selected = new Set([...slugs].filter((slug) => declared.has(slug) || requested.includes(slug)))
    const candidates = installed.filter((p) => !selected.has(p.slug))
    if (yes || candidates.length === 0 || this.jsonEnabled() || !isInteractive()) return selected

    // `lps pull` asks once, in its first pass (which plans what the picks add to loopress.json):
    // the pass that writes reuses the answer instead of asking again.
    const picked = this.alreadyPlanned && Pull.firstPassPicks ? Pull.firstPassPicks : await checkbox({
      choices: candidates.map((p) => ({name: `${p.slug} ${p.version}${p.active ? '' : ' (inactive)'}`, value: p.slug})),
      message: 'Which of these plugins should the project track? Leave the ones that only belong on this environment unticked.',
    })
    if (this.planOnly) Pull.firstPassPicks = picked
    for (const slug of picked) selected.add(slug)

    return selected
  }
}
