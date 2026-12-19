import {serializeLocalConfig} from '../../../adapters/files/loopress-config.js'
import {LoopressCommand} from '../../../core/base.js'
import {mergePluginManifest} from '../../../resources/dependencies/plugins.js'
import {parseInstalledThemes, type WpNativeTheme} from '../../../resources/dependencies/themes.js'

type PullResult = {
  added: string[]
  merged: Record<string, string>
  status: 'dry-run' | 'success'
  updated: Array<{from: string; slug: string; to: string}>
}

export default class Pull extends LoopressCommand {
  static override description = 'Pull installed themes from WordPress into loopress.json, pinned to their live versions'
  static override enableJsonFlag = true
  static override examples = ['$ lps theme version pull']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
  }

  async run(): Promise<PullResult> {
    const {url} = this.siteConfig

    this.log(`Pulling themes from ${url}`)

    const raw = await this.wp.get<WpNativeTheme[]>('wp/v2/themes')
    // A theme with no Version header can't be pinned, and `theme version push` would then fail on
    // it: the Loopress child theme (`<parent>-loopress`, written by `theme child push`) is one.
    const installed = parseInstalledThemes(raw)
    const unversioned = installed.filter((t) => t.version === '').map((t) => t.slug)
    const incoming = Object.fromEntries(installed.filter((t) => t.version !== '').map((t) => [t.slug, t.version]))
    if (unversioned.length > 0) this.log(`  - Skipped: ${unversioned.join(', ')} (no version to pin)`)

    const {added, merged, updated} = mergePluginManifest(this.localConfig.themes ?? {}, incoming)

    const config = serializeLocalConfig({...this.localConfig, themes: merged})
    await this.pullFiles(process.cwd(), {files: this.dryRun ? undefined : [{content: config, path: 'loopress.json'}], only: ['loopress.json']})

    if (this.dryRun) {
      this.log(`[dry-run] Would write ${Object.keys(merged).length} themes to loopress.json`)
      return {added, merged, status: 'dry-run', updated}
    }

    this.log(`Wrote ${Object.keys(merged).length} themes to loopress.json`)
    if (added.length > 0) this.log(`  + Added: ${added.join(', ')}`)
    for (const u of updated) this.log(`  ~ Updated: ${u.slug} ${u.from} → ${u.to}`)

    return {added, merged, status: 'success', updated}
  }
}
