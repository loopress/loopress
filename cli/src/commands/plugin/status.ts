import type {WpNativePlugin} from '../../types/plugin.js'

import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../../core/base.js'
import {diffPlugins, lockedWpackagistSlugs, parseInstalledPlugins} from '../../resources/dependencies/plugins.js'

type StatusResult = {
  // Installed outside Loopress.
  collisions?: string[]
  drift: boolean
  inactive: string[]
  missing: string[]
  // Managed by Loopress but dropped from loopress.json.
  removed?: string[]
  status: 'clean' | 'drift'
  // Recorded as inactive in loopress.json but active on the site.
  unexpectedlyActive?: string[]
  untrackedActive: string[]
  wrongVersion: Array<{live: string; pinned: string; slug: string}>
}

export default class Status extends LoopressCommand {
  static override description = 'Compare the plugins on WordPress with loopress.json'
  static override enableJsonFlag = true
  static override examples = ['$ lps plugin status']
  static override flags = {}

  async run(): Promise<StatusResult> {
    const {url} = this.siteConfig

    const manifest = this.localConfig.plugins ?? {}

    const raw = await this.wp.get<WpNativePlugin[]>('wp/v2/plugins')
    const installed = parseInstalledPlugins(raw)
    const managed = lockedWpackagistSlugs(await this.fetchInstanceLock(), 'plugin')

    const diff = diffPlugins(manifest, installed, managed)

    const missing = diff.toInstall.map((a) => a.slug)
    const wrongVersion = diff.toPin.map((p) => ({live: p.from, pinned: p.to, slug: p.slug}))
    const inactive = diff.toActivate.map((a) => a.slug)
    const unexpectedlyActive = diff.toDeactivate.map((a) => a.slug)
    const {untrackedActive} = diff
    // `collisions` are also drift (Loopress doesn't own them yet); surface them under missing's
    // banner so `plugin push --force` is the obvious next step.
    const collisions = diff.collisions.map((c) => c.slug)

    const drift =
      missing.length > 0 ||
      wrongVersion.length > 0 ||
      inactive.length > 0 ||
      unexpectedlyActive.length > 0 ||
      diff.toRemove.length > 0 ||
      collisions.length > 0

    if (!drift && untrackedActive.length === 0) {
      this.log(`Clean, matches loopress.json (${url})`)
      return {drift: false, inactive: [], missing: [], status: 'clean', untrackedActive: [], wrongVersion: []}
    }

    if (missing.length > 0) this.log(`Not installed: ${missing.join(', ')}`)
    if (collisions.length > 0)
      this.log(`Installed outside Loopress (run \`plugin push --force\`): ${collisions.join(', ')}`)
    for (const w of wrongVersion) this.log(`Version drift: ${w.slug} is ${w.live}, loopress.json pins ${w.pinned}`)
    if (inactive.length > 0) this.log(`Pinned but inactive: ${inactive.join(', ')}`)
    if (unexpectedlyActive.length > 0) this.log(`Pinned inactive but active: ${unexpectedlyActive.join(', ')}`)
    if (diff.toRemove.length > 0)
      this.log(`Managed by Loopress but dropped from loopress.json: ${diff.toRemove.join(', ')}`)
    if (untrackedActive.length > 0) this.log(`Active but untracked: ${untrackedActive.join(', ')}`)

    // exit() throws before oclif prints the --json result, which a CI or an agent reading it needs most here.
    if (drift) {
      if (this.jsonEnabled()) process.exitCode = 1
      else this.exit(1)
    }

    return {
      ...(drift && {collisions, removed: diff.toRemove}),
      drift,
      inactive,
      missing,
      status: drift ? 'drift' : 'clean',
      unexpectedlyActive,
      untrackedActive,
      wrongVersion,
    }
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
