import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../../core/base.js'
import {lockedWpackagistSlugs} from '../../resources/dependencies/plugins.js'
import {diffThemes, parseInstalledThemes, type WpNativeTheme} from '../../resources/dependencies/themes.js'

type StatusResult = {
  drift: boolean
  missing: string[]
  status: 'clean' | 'drift'
  wrongVersion: Array<{live: string; pinned: string; slug: string}>
}

export default class Status extends LoopressCommand {
  static override description = 'Compare the themes on WordPress against loopress.json and report version drift'
  static override enableJsonFlag = true
  static override examples = ['$ lps theme status']
  static override flags = {}

  async run(): Promise<StatusResult> {
    const {url} = this.siteConfig

    const manifest = this.localConfig.themes ?? {}
    const raw = await this.wp.get<WpNativeTheme[]>('wp/v2/themes')
    const installed = parseInstalledThemes(raw)
    const managed = lockedWpackagistSlugs(await this.fetchInstanceLock(), 'theme')
    const diff = diffThemes(manifest, installed, managed)

    const missing = [...diff.toInstall.map((a) => a.slug), ...diff.collisions.map((c) => c.slug)]
    const wrongVersion = diff.toPin.map((p) => ({live: p.from, pinned: p.to, slug: p.slug}))
    const drift = missing.length > 0 || wrongVersion.length > 0 || diff.toRemove.length > 0

    if (!drift) {
      this.log(`Clean, matches loopress.json (${url})`)
      return {drift: false, missing: [], status: 'clean', wrongVersion: []}
    }

    if (diff.toInstall.length > 0) this.log(`Not installed: ${diff.toInstall.map((a) => a.slug).join(', ')}`)
    if (diff.collisions.length > 0) this.log(`Installed outside Loopress: ${diff.collisions.map((c) => c.slug).join(', ')}`)
    for (const w of wrongVersion) this.log(`Version drift: ${w.slug} is ${w.live}, loopress.json pins ${w.pinned}`)
    if (diff.toRemove.length > 0) this.log(`Managed by Loopress but dropped from loopress.json: ${diff.toRemove.join(', ')}`)

    this.exit(1)
  }

  private async fetchInstanceLock(): Promise<null | string> {
    try {
      const {composerLock} = await this.wp.get<{composerLock: string}>('loopress/v1/composer/lock')
      return composerLock
    } catch (error) {
      if (isNotFoundError(error)) return null
      throw error
    }
  }
}
