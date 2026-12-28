import {Flags} from '@oclif/core'
import {join} from 'node:path'

import {confirmUninstall} from '../../../adapters/prompts/interactive.js'
import {isNotFoundError} from '../../../adapters/wordpress/wp-client.js'
import {PushCommand, type PushRefusal} from '../../../core/push-command.js'
import {assertNoWpackagist} from '../../../resources/dependencies/composer.js'
import {planThemeVersions, themeLockProvider} from '../../../resources/dependencies/lockfile.js'
import {parseCollisions, SYNC_TIMEOUT_MS, type SyncResponse} from '../../../resources/dependencies/sync.js'
import {parseInstalledThemes, type ThemeDiff, type WpNativeTheme} from '../../../resources/dependencies/themes.js'
import {errorMessage} from '../../../utils/narrow.js'
import {pluralize} from '../../../utils/pluralize.js'
import {uninstallNotice} from '../../../utils/uninstall-notice.js'

type PushResult = {
  installed: string[]
  pinned: string[]
  removed: string[]
  status: 'clean' | 'dry-run' | 'success'
}

const CLEAN: PushResult = {installed: [], pinned: [], removed: [], status: 'clean'}

export default class Push extends PushCommand {
  static override description = 'Install the themes of loopress.json on WordPress'
  static override enableJsonFlag = true
  static override examples = ['$ lps theme version push', '$ lps theme version push --force']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
    force: Flags.boolean({default: false, description: 'Allow downgrades and take over themes installed outside Loopress'}),
  }

  async run(): Promise<PushResult> {
    const {flags} = await this.parse(Push)
    const {force} = flags

    await assertNoWpackagist(join(process.cwd(), this.rootDir, 'composer.json')).catch((error: unknown) => this.error(errorMessage(error)))

    const manifest = this.localConfig.themes ?? {}
    if (Object.keys(manifest).length === 0) {
      this.error('No themes found in loopress.json. Run `lps theme version pull` first.')
    }

    this.log(`Pushing themes to ${this.siteConfig.url}`)
    const raw = await this.wp.get<WpNativeTheme[]>('wp/v2/themes')
    const installed = parseInstalledThemes(raw)
    const {changes, diff, refused, remote: beforeState} = await planThemeVersions(manifest, installed, await this.fetchInstanceLock(), force)

    this.refuse(diff, refused)

    // Uninstalling the theme WordPress is currently rendering leaves the site with no active
    // theme, which is a hard fatal. --force does not override this: switch the active theme
    // on the site first, then the removal is safe. A --force takeover of a collision hits the
    // same fatal: the server moves the existing folder out of the way before reinstalling it,
    // so the active theme is briefly missing either way, an active collision is just as
    // dangerous as an active removal.
    const activeRemoval = [...diff.toRemove, ...diff.collisions.map((c) => c.slug)].find(
      (slug) => installed.find((t) => t.slug === slug)?.active,
    )
    if (activeRemoval) {
      this.error(
        `Refusing to uninstall "${activeRemoval}": it is the site's active theme. ` +
          'Switch the site to another theme, then re-run to remove it.',
      )
    }

    // A "latest" pin never shows as drift, but its newest upstream release may have moved, so
    // a push must still run `composer update` to pick it up.
    const hasLatestPin = Object.values(manifest).includes('latest')
    if (!hasLatestPin && isNoop(diff)) {
      this.log('Everything is already clean.')
      return {...CLEAN}
    }

    if (isNoop(diff)) this.log('Refreshing themes pinned to "latest" to their newest releases.')

    for (const a of diff.toInstall) this.log(`  + ${a.slug} ${a.version}`)
    for (const p of diff.toPin) this.log(`  ~ ${p.slug} ${p.from} to ${p.to}`)
    for (const s of diff.toRemove) this.log(`  - ${s}`)
    for (const c of diff.collisions) this.log(`  ! ${c.slug} (take over)`)

    if (this.dryRun) {
      if (diff.toRemove.length > 0) this.warn(uninstallNotice('theme', diff.toRemove))
      return result(diff, 'dry-run', diff.toRemove, true)
    }

    if (!(await confirmUninstall(diff.toRemove, this.yes))) this.error('Aborted.')

    // Read again: the site may have changed while the confirmation was pending.
    const baseline = (await this.readStateForSnapshot(themeLockProvider)) ?? beforeState
    let removed = diff.toRemove
    await this.applyPush(
      {beforeState: baseline, changes, dir: '', failed: (count) => `${pluralize(count, 'theme')} failed to push.`, provider: themeLockProvider},
      async () => {
        // The whole manifest goes in one Composer sync: a "latest" pin runs it even when nothing else changed.
        await this.writePlannedAll(async () => {
          const response = await this.sync(manifest, force)
          if (response.output.trim()) this.log(response.output.trim())
          this.log('Themes synced.')
          removed = response.removed ?? diff.toRemove
        }, hasLatestPin)
      },
    )

    return result(diff, 'success', removed, force)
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

  // The plan's refusals (planThemeVersions), accepted by --force: the themes go in one Composer
  // sync, so one refused theme stops the whole push before anything is written.
  private refuse(diff: ThemeDiff, refused: PushRefusal[]): void {
    const ids = new Set(refused.map((refusal) => refusal.id))
    const collisions = diff.collisions.filter((c) => ids.has(c.slug))
    if (collisions.length > 0) {
      const list = collisions.map((c) => `${c.slug} (${c.installedVersion})`).join(', ')
      this.error(`${list} installed outside Loopress. Re-run with --force to take them over, or remove them from loopress.json.`)
    }

    const downgrades = diff.toPin.filter((p) => ids.has(p.slug))
    if (downgrades.length > 0) {
      const list = downgrades.map((p) => `${p.slug} ${p.from} to ${p.to}`).join(', ')
      this.error(`Refusing to downgrade: ${list}. Re-run with --force.`)
    }
  }

  private async sync(manifest: Record<string, string>, force: boolean): Promise<SyncResponse> {
    try {
      return await this.wp.post<SyncResponse>(
        'loopress/v1/composer/sync',
        {force, intent: {themes: manifest}, lock: null},
        {timeoutMs: SYNC_TIMEOUT_MS},
      )
    } catch (error) {
      if (parseCollisions(error)) {
        this.error('The site rejected the push: themes installed outside Loopress. Re-run with --force.')
      }

      throw error
    }
  }
}

function isNoop(diff: ThemeDiff): boolean {
  return (
    diff.toInstall.length === 0 && diff.toPin.length === 0 && diff.toRemove.length === 0 && diff.collisions.length === 0
  )
}

function result(diff: ThemeDiff, status: PushResult['status'], removed: string[], includeCollisions: boolean): PushResult {
  const collisionSlugs = includeCollisions ? diff.collisions.map((c) => c.slug) : []
  return {
    installed: [...diff.toInstall.map((a) => a.slug), ...collisionSlugs],
    pinned: diff.toPin.map((p) => p.slug),
    removed,
    status,
  }
}
