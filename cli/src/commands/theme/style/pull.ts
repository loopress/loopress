import {Args} from '@oclif/core'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import {LoopressCommand} from '../../../lib/base.js'
import {asRecord, writeJsonFile} from '../../../lib/write-json-file.js'
import {
  canonicalGlobalStyles,
  getActiveThemeGlobalStyles,
  globalStylesEndpoint,
  type GlobalStylesRecord,
  themeStylesFileName,
} from '../../../utils/theme-styles-format.js'

type ThemeStylePullResult = {file: string; status: 'dry-run' | 'success'}

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to theme styles directory (overrides project config)'}),
  }

  static override description =
    "Pull the active block theme's Global Styles customizations (Site Editor > Styles) from WordPress into a local file"

  static override enableJsonFlag = true
  static override examples = ['$ lps theme style pull']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
  }

  async run(): Promise<ThemeStylePullResult> {
    const {args} = await this.parse(Pull)
    const {url} = this.siteConfig
    const dir = this.resolveThemeStylesPath(args.path)

    this.log(`Pulling Global Styles from ${url}`)

    const {id, stylesheet} = await getActiveThemeGlobalStyles(this.wp)
    const item = await this.wp.get<GlobalStylesRecord>(globalStylesEndpoint(id))
    const file = join(dir, themeStylesFileName(stylesheet))

    await this.guardLocalChanges([file])

    if (this.dryRun) {
      this.log(`[dry-run] Would pull Global Styles for "${stylesheet}" to ${file}`)
      return {file, status: 'dry-run'}
    }

    await mkdir(dir, {recursive: true})
    // A file already holding these styles keeps its stored form (`var:preset|...`, one-line palettes).
    const canonical = canonicalGlobalStyles(item)
    await writeJsonFile(file, canonical, (existing) => isDeepStrictEqual(canonicalGlobalStyles(asRecord(existing)), canonical))
    // The baseline of the next push's outside-edits guard: what this pull brought in.
    this.recordPulledKeys('theme-style', [stylesheet])
    await this.commitLastSeen(dir)
    this.log(`Pulled Global Styles for "${stylesheet}" to ${file}`)
    return {file, status: 'success'}
  }
}
