import {Args} from '@oclif/core'
import {Buffer} from 'node:buffer'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import {resolveResourceDir} from '../../../adapters/files/resource-dirs.js'
import {asRecord, jsonFileContent, readJsonIfAny} from '../../../adapters/files/write-json-file.js'
import {LoopressCommand} from '../../../core/base.js'
import {THEME_STYLE} from '../../../resources/theme-style/descriptor.js'
import {
  canonicalGlobalStyles,
  getActiveThemeGlobalStyles,
  globalStylesEndpoint,
  type GlobalStylesRecord,
  keepFileForm,
  themeStylesFileName,
} from '../../../resources/theme-style/format.js'

type ThemeStylePullResult = {file: string; status: 'dry-run' | 'success'}

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to theme styles directory (overrides project config)'}),
  }

  static override description =
    "Pull Global Styles from WordPress"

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

    // A file already holding these styles keeps its bytes. Otherwise each part that did not change
    // keeps its form in the file (`var:preset|...`).
    const canonical = canonicalGlobalStyles(item)
    const tracked = asRecord(await readJsonIfAny(file))
    // `$schema` and `version` only exist in the file: the site's value never removes them.
    const fileOnly = Object.fromEntries(Object.entries(tracked).filter(([key]) => key === '$schema' || key === 'version'))
    const content = await jsonFileContent(file, keepFileForm(tracked, {...fileOnly, ...canonical}), (existing) => isDeepStrictEqual(canonicalGlobalStyles(asRecord(existing)), canonical))
    await this.pullFiles(dir, {files: [{content: typeof content === 'string' ? Buffer.from(content) : content, path: fileName}], only: [fileName]})
    // The baseline of the next push's outside-edits guard: what this pull brought in.
    this.recordPulledKeys('theme-style', [stylesheet])
    await this.commitLastSeen(dir)
    this.log(`Pulled Global Styles for "${stylesheet}" to ${file}`)
    return {file, status: 'success'}
  }
}
