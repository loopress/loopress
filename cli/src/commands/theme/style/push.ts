import {Args} from '@oclif/core'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {resolveResourceDir} from '../../../adapters/files/resource-dirs.js'
import {type PushChange, PushCommand} from '../../../core/push-command.js'
import {getResourceStateProvider, type ResourceStateProvider} from '../../../core/resource-state.js'
import {THEME_STYLE} from '../../../resources/theme-style/descriptor.js'
import {canonicalGlobalStyles, getActiveThemeGlobalStyles, globalStylesEndpoint, globalStylesFileProblem, themeStylesFileName} from '../../../resources/theme-style/format.js'
import {errorCode, isRecord} from '../../../utils/narrow.js'

type ThemeStylePushResult = {changes?: PushChange[]; file: string; status: 'dry-run' | 'success'}

export default class Push extends PushCommand {
  static override args = {
    path: Args.string({description: 'Path to theme styles directory (overrides project config)'}),
  }

  static override description =
    "Push Global Styles to WordPress"

  static override enableJsonFlag = true
  static override examples = ['$ lps theme style push']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
  }

  // The local file holds no customization: this push clears the site's.
  private reset = false

  // The active theme always has a Global Styles record: an uncustomized one has no state entry,
  // yet the push updates it, it never creates one. A reset of an uncustomized site changes nothing.
  protected override previewChange(change: PushChange): PushChange {
    return change.status === 'created' ? {...change, status: this.reset ? 'unchanged' : 'changed'} : change
  }

  async run(): Promise<ThemeStylePushResult> {
    const {args} = await this.parse(Push)
    const {url} = this.siteConfig
    const dir = resolveResourceDir(THEME_STYLE.id, this.localConfig, args.path)

    this.log(`Pushing Global Styles to ${url}`)

    const {id, stylesheet} = await getActiveThemeGlobalStyles(this.wp)
    const file = join(dir, themeStylesFileName(stylesheet))

    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        this.error(`No local Global Styles file found for the active theme ("${file}"). Run \`lps theme style pull\` first.`)
      }

      throw error
    }

    const local: unknown = JSON.parse(raw)
    // Never fall back to empty settings/styles: that push would wipe the site's customizations.
    if (!isRecord(local)) throw new Error(`${file} is not a JSON object`)
    const problem = globalStylesFileProblem(local)
    if (problem !== null) this.error(`${file}: ${problem}. Nothing was pushed.`)
    const {settings, styles} = local

    // Only the active theme's file is pushed, whatever else the directory holds.
    const stored = getResourceStateProvider('theme-style')
    // An empty file has no state entry, like an uncustomized site, so diff reports no drift. For
    // this push it is a reset that clears the site's customizations: the outside-edits guard and
    // the dry run must see it, so the push's local state keeps it.
    const provider: ResourceStateProvider = {
      ...stored,
      local: async (localDir, onWarn, wp) => {
        const state = await stored.local(localDir, onWarn, wp)
        this.reset = !state.has(stylesheet)
        if (this.reset) state.set(stylesheet, canonicalGlobalStyles({settings, styles}))
        return state
      },
    }
    const beforeState = await this.captureBeforePushState(provider, dir, (name) => name === stylesheet)

    if (this.dryRun) return {changes: this.previewChanges, file, status: 'dry-run'}

    // A second Global Styles write of the same values still adds a revision on the site (skipped
    // as unchanged). Also after a no-op push: the last-seen baseline must follow the site, no
    // snapshot is stored.
    await this.applyPush({beforeState, dir, failed: () => 'Global Styles failed to push.', provider}, async () => {
      await this.writePlanned({
        id: (name) => name,
        items: [stylesheet],
        plural: 'Global Styles',
        write: async () => {
          await this.wp.post(globalStylesEndpoint(id), {settings: settings ?? {}, styles: styles ?? {}})
          this.log(`Pushed: ${file}`)
        },
      })
    })

    return {file, status: 'success'}
  }
}
