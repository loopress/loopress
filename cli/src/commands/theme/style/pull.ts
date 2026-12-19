import {Args} from '@oclif/core'
import {Buffer} from 'node:buffer'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import {resolveResourceDir} from '../../../adapters/files/resource-dirs.js'
import {asRecord, jsonFileContent} from '../../../adapters/files/write-json-file.js'
import {LoopressCommand} from '../../../core/base.js'
import {THEME_STYLE} from '../../../resources/theme-style/descriptor.js'
import {
  canonicalGlobalStyles,
  getActiveThemeGlobalStyles,
  globalStylesEndpoint,
  type GlobalStylesRecord,
  themeStylesFileName,
} from '../../../resources/theme-style/format.js'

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
    const dir = resolveResourceDir(THEME_STYLE.id, this.localConfig, args.path)

    this.log(`Pulling Global Styles from ${url}`)

    const {id, stylesheet} = await getActiveThemeGlobalStyles(this.wp)
    const item = await this.wp.get<GlobalStylesRecord>(globalStylesEndpoint(id))
    const fileName = themeStylesFileName(stylesheet)
    const file = join(dir, fileName)

    if (this.dryRun) {
      await this.pullFiles(dir, {files: undefined, only: [fileName]})
      this.log(`[dry-run] Would pull Global Styles for "${stylesheet}" to ${file}`)
      return {file, status: 'dry-run'}
    }

    // A file already holding these styles keeps its stored form (`var:preset|...`, one-line palettes).
    const canonical = canonicalGlobalStyles(item)
    const content = await jsonFileContent(file, canonical, (existing) => isDeepStrictEqual(canonicalGlobalStyles(asRecord(existing)), canonical))
    await this.pullFiles(dir, {files: [{content: typeof content === 'string' ? Buffer.from(content) : content, path: fileName}], only: [fileName]})
    // The baseline of the next push's outside-edits guard: what this pull brought in.
    this.recordPulledKeys('theme-style', [stylesheet])
    await this.commitLastSeen(dir)
    this.log(`Pulled Global Styles for "${stylesheet}" to ${file}`)
    return {file, status: 'success'}
  }
}
