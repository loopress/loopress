import {Flags} from '@oclif/core'
import {join} from 'node:path'
import pMap from 'p-map'

import {confirmUninstall} from '../../adapters/prompts/interactive.js'
import {isNotFoundError, parseBody, responseOf} from '../../adapters/wordpress/wp-client.js'
import {collectInSyncStep, PushCommand, type PushRefusal} from '../../core/push-command.js'
import {assertNoWpackagist} from '../../resources/dependencies/composer.js'
import {planPlugins, pluginLockProvider} from '../../resources/dependencies/lockfile.js'
import {
  parseInstalledPlugins,
  type PluginDiff,
  preferredCopy,
} from '../../resources/dependencies/plugins.js'
import {
  parseCollisions,
  SYNC_TIMEOUT_MS,
  type SyncIntent,
  type SyncResponse,
} from '../../resources/dependencies/sync.js'
import {requestPluginInfo} from '../../resources/dependencies/wporg.js'
import {
  type InstalledPlugin,
  pinActive,
  pinProblem,
  pinVersion,
  pinVersions,
  type PluginManifest,
  type WpNativePlugin,
} from '../../types/plugin.js'
import {causeOf, errorMessage, isRecord} from '../../utils/narrow.js'
import {uninstallNotice} from '../../utils/uninstall-notice.js'
import {isExactVersion} from '../../utils/version.js'

type PushResult = {
  activated: string[]
  deactivated: string[]
  installed: string[]
  pinned: string[]
  pruned: string[]
  pruneSkipped: string[]
  removed: string[]
  status: 'clean' | 'dry-run' | 'success'
}

const CLEAN: PushResult = {
  activated: [],
  deactivated: [],
  installed: [],
  pinned: [],
  pruneSkipped: [],
  pruned: [],
  removed: [],
  status: 'clean',
}

type Plugin = {file: string; slug: string}

// The wanted plugins: loopress.json only. composer.json holds libraries, `lps composer push`.
type Source = {
  intent: SyncIntent
  manifest: PluginManifest
}

export default class Push extends PushCommand {
  static override description =
    'Install the plugins of loopress.json on WordPress'

  static override enableJsonFlag = true
  static override examples = ['$ lps plugin push', '$ lps plugin push --dry-run', '$ lps plugin push --force --prune']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
    force: Flags.boolean({
      default: false,
      description: 'Allow downgrades and let Loopress take over plugins installed outside it (replaces their files)',
    }),
    prune: Flags.boolean({
      default: false,
      description: 'Deactivate WordPress.org plugins that are active on the site but absent from loopress.json; others are skipped',
    }),
  }

  async run(): Promise<PushResult> {
    const {flags} = await this.parse(Push)
    const {force, prune} = flags
    const source = await this.loadSource()

    this.log(`Pushing plugins to ${this.siteConfig.url}`)

    const raw = await this.wp.get<WpNativePlugin[]>('wp/v2/plugins')
    const installed = parseInstalledPlugins(raw)
    const {changes, diff, refused, remote: beforeState} = await planPlugins(source.manifest, installed, await this.fetchInstanceLock(), force)

    this.refuse(diff, refused)

    const {pruneSkipped, toPrune} = prune
      ? await this.splitPrunable(diff.untrackedActive)
      : {pruneSkipped: [], toPrune: []}
    // A "latest" pin (or a Composer constraint) never shows as drift, but its newest upstream
    // release may have moved since the last push, so a push must still run `composer update`.
    const hasFloatingPin = Object.values(source.manifest).some((pin) => !isExactVersion(pinVersion(pin)))
    if (!hasFloatingPin && isNoop(diff, toPrune)) {
      this.log('Everything is already clean.')
      if (!this.dryRun) {
        // `lps push` counts this step as one that wrote nothing, for its "Nothing to push".
        collectInSyncStep()
        // The inventory still matters to the console when nothing had to change.
        await this.recordDeployment('success')
      }

      return {...CLEAN, pruneSkipped}
    }

    if (isNoop(diff, toPrune)) this.log('Refreshing plugins not pinned to an exact version to their newest releases.')
    logPlan(this, diff, toPrune)

    if (this.dryRun) {
      if (diff.toRemove.length > 0) this.warn(uninstallNotice('plugin', diff.toRemove))
      return this.result(diff, {includeCollisions: true, pruneSkipped, pruned: toPrune, removed: diff.toRemove, status: 'dry-run'})
    }

    if (!(await confirmUninstall(diff.toRemove, this.yes))) this.error('Aborted.')
    // Read again: the site may have changed while the confirmation was pending.
    const baseline = (await this.readStateForSnapshot(pluginLockProvider)) ?? beforeState
    let toActivate: Plugin[] = []
    let removed = diff.toRemove
    await this.applyPush(
      {beforeState: baseline, changes, dir: '', failed: (count) => `${count} plugin(s) failed to push.`, provider: pluginLockProvider},
      async () => {
        // The whole manifest goes in one Composer sync, with the activations around it. Past the
        // clean check above, something asks for it: a change, a prune or a floating pin.
        await this.writePlannedAll(async () => {
          const switchedOff = await this.deactivateEndangered(installed, diff, force)
          // Plugins switched off for the file swap come back on, unless loopress.json wants them inactive.
          const deactivated = switchedOff.filter(
            (p) => !diff.toRemove.includes(p.slug) && pinActive(source.manifest[p.slug]),
          )

          let response: SyncResponse
          try {
            response = await this.sync(source.intent, force)
          } catch (error) {
            // The file swap never happened, so restore the plugins we defensively deactivated
            // instead of leaving the site with them switched off.
            await this.activate(deactivated)
            throw error
          }

          const {newlyInstalled, takenOver} = await this.installedBySync(installed, diff, force)
          // A re-pinned plugin that was inactive is not in diff.toActivate (the pin diff wins) and was
          // not switched off by us, so it must be switched on here when its pin wants it active.
          const repinnedInactive = installed.filter(
            (p) => !p.active && diff.toPin.some((t) => t.slug === p.slug) && pinActive(source.manifest[p.slug]),
          )
          toActivate = [
            ...deactivated.filter((p) => takenOver.every((t) => t.slug !== p.slug)),
            ...diff.toActivate,
            ...repinnedInactive,
            ...[...newlyInstalled, ...takenOver].filter((p) => pinActive(source.manifest[p.slug])),
          ]
          const toDeactivate = [...diff.toDeactivate, ...installed.filter((p) => toPrune.includes(p.slug))]

          await this.deactivate(toDeactivate)
          await this.activate(toActivate)

          if (response.output.trim()) this.log(response.output.trim())
          this.log('Plugins synced.')
          removed = response.removed ?? diff.toRemove
        }, true)
      },
    )

    return this.result(diff, {
      activated: toActivate.map((p) => p.slug),
      includeCollisions: force,
      pruneSkipped,
      pruned: toPrune,
      removed,
      status: 'success',
    })
  }

  // WordPress refuses to activate a plugin whose `Requires Plugins` are inactive, and loopress.json
  // has no dependency order (dokan-lite sorts before woocommerce). A refused plugin is retried
  // after the others, until a round activates nothing.
  private async activate(pending: Plugin[]): Promise<void> {
    if (pending.length === 0) return

    const blocked: Plugin[] = []
    let missing: string[] = []
    await pMap(pending, async (plugin) => {
      this.log(`  ⊙ activating ${plugin.slug}`)

      try {
        await this.wp.put(`wp/v2/plugins/${plugin.file}`, {status: 'active'})
      } catch (error) {
        const notInstalled = missingDependencies(error)
        if (!notInstalled) throw error
        blocked.push(plugin)
        missing = [...missing, ...notInstalled]
      }
    }, {concurrency: 1})

    if (blocked.length === pending.length) {
      const hint = missing.length > 0 ? ` Not installed: ${[...new Set(missing)].join(', ')}.` : ''
      this.error(
        `Could not activate ${blocked.map((p) => p.slug).join(', ')}: WordPress reports required plugins missing or inactive.${hint} ` +
          'Add them with `lps plugin add <slug>`, then push again.',
      )
    }

    if (blocked.length > 0) await this.activate(blocked)
  }

  private async deactivate(plugins: Plugin[]): Promise<void> {
    await pMap(plugins, async (plugin) => {
      this.log(`  ⊘ deactivating ${plugin.slug}`)

      await this.wp.put(`wp/v2/plugins/${plugin.file}`, {status: 'inactive'})
    }, {concurrency: 1})
  }

  // Deactivate anything whose folder is about to be deleted or replaced (removed, re-pinned to
  // a new version, or taken over with --force), so the site does not fatal in the window
  // between removal and Composer finishing the install. Returns the plugins it switched off so
  // the caller can switch the still-wanted ones back on.
  private async deactivateEndangered(
    installed: InstalledPlugin[],
    diff: PluginDiff,
    force: boolean,
  ): Promise<Plugin[]> {
    const endangered = new Set([
      ...diff.toRemove,
      ...diff.toPin.map((p) => p.slug),
      ...(force ? diff.collisions.map((c) => c.slug) : []),
    ])
    const victims = installed.filter((p) => p.active && endangered.has(p.slug))
    await this.deactivate(victims)
    return victims
  }

  // The site's live composer.lock tells us which plugins Loopress already manages, so the plan
  // can preview removals and tell an unmanaged folder (collision) apart from a re-pin. 404 =
  // nothing pushed yet.
  private async fetchInstanceLock(): Promise<null | string> {
    try {
      const {composerLock} = await this.wp.get<{composerLock: string}>('loopress/v1/composer/lock')
      return composerLock
    } catch (error) {
      if (isNotFoundError(error)) return null
      throw error
    }
  }

  // New and taken-over plugins only get their final WordPress id (folder/main-file) once
  // sync() has installed them: read it from the site. A taken-over plugin is activated from
  // the folder Composer installed, with no stale copy left beside it.
  private async installedBySync(
    installed: InstalledPlugin[],
    diff: PluginDiff,
    force: boolean,
  ): Promise<{newlyInstalled: Plugin[]; takenOver: Plugin[]}> {
    const collisions = force ? diff.collisions.map((c) => c.slug) : []
    if (diff.toInstall.length === 0 && collisions.length === 0) return {newlyInstalled: [], takenOver: []}

    const afterSync = parseInstalledPlugins(await this.wp.get<WpNativePlugin[]>('wp/v2/plugins'))
    const takenOver = filesFor(collisions, afterSync)
    const kept = await this.removeStaleCopies(installed, afterSync, takenOver)
    return {
      newlyInstalled: filesFor(diff.toInstall.map((p) => p.slug), afterSync),
      takenOver: takenOver.filter((p) => !kept.includes(p.slug)),
    }
  }

  private async loadSource(): Promise<Source> {
    // The libraries of composer.json are `lps composer push`'s business, but a plugin there would
    // be pushed twice with two meanings: refuse it with the block to paste in loopress.json.
    await assertNoWpackagist(join(process.cwd(), this.rootDir, 'composer.json')).catch((error: unknown) => this.error(errorMessage(error)))

    const manifest = this.localConfig.plugins ?? {}
    if (Object.keys(manifest).length === 0) {
      this.error('No plugins found in loopress.json. Run `lps plugin pull` or `lps plugin add <slug>` first.')
    }

    // A mistyped key (`activate`) would otherwise push the plugin with the default state.
    const problems = Object.entries(manifest).flatMap(([slug, pin]) => pinProblem(slug, pin) ?? [])
    if (problems.length > 0) this.error(`Invalid loopress.json: ${problems.join('; ')}. Fix it, then push again.`)

    return {
      intent: {plugins: pinVersions(manifest)},
      manifest,
    }
  }

  // The plan's refusals (planPlugins), accepted by --force: the plugins go in one Composer sync,
  // so one refused plugin stops the whole push before anything is written.
  private refuse(diff: PluginDiff, refused: PushRefusal[]): void {
    const ids = new Set(refused.map((refusal) => refusal.id))
    const collisions = diff.collisions.filter((c) => ids.has(c.slug))
    if (collisions.length > 0) {
      const list = collisions.map((c) => `${c.slug} (${c.installedVersion})`).join(', ')
      this.error(
        `${collisions.length} plugin(s) are already installed outside Loopress: ${list}. ` +
          'Re-run with `--force`, keeping the other flags you passed (such as `--env` and `--dry-run`), to let Loopress manage them (this replaces their files with the WPackagist build, ' +
          `local modifications are lost), or remove them from loopress.json.`,
      )
    }

    const downgrades = diff.toPin.filter((p) => ids.has(p.slug))
    if (downgrades.length > 0) {
      const list = downgrades.map((p) => `${p.slug} ${p.from} to ${p.to}`).join(', ')
      this.error(
        `Refusing to downgrade: ${list}. A downgrade only replaces plugin files, it does not undo database ` +
          `migrations the newer version ran, which can break the site. Re-run with \`--force\`, keeping the other flags you passed, or bump the version in loopress.json.`,
      )
    }
  }

  // A takeover installs `wp-content/plugins/<slug>/`, but the plugin it replaces may live
  // elsewhere: core's Hello Dolly is `hello.php`, which the site lists under the slug
  // `hello-dolly`. Composer leaves that file in place, and both copies declare the same
  // functions, so activating them together would fatal: delete the stale copy, as --force says.
  // Returns the slugs whose stale copy could not be deleted: the caller must not activate
  // their replacement beside it. Copies the sync already removed are skipped, and a failed
  // deletion does not stop the others or the activations.
  private async removeStaleCopies(
    installed: InstalledPlugin[],
    afterSync: InstalledPlugin[],
    managedCopies: Plugin[],
  ): Promise<string[]> {
    const replaced = installed.flatMap((old) => {
      const copy = managedCopies.find((c) => c.slug === old.slug && c.file !== old.file)
      return copy && afterSync.some((a) => a.file === old.file) ? [{copy, old}] : []
    })
    const kept: string[] = []
    await pMap(replaced, async ({copy, old}) => {
      this.log(`  ✕ removing ${old.file} (replaced by ${copy.file})`)
      try {
        // Deactivated before the sync if it was active (deactivateEndangered): WordPress
        // refuses to delete an active plugin.
        await this.wp.delete(`wp/v2/plugins/${old.file}`)
      } catch (error) {
        kept.push(old.slug)
        this.warn(
          `Could not delete ${old.file}: ${error instanceof Error ? error.message : String(error)}. ` +
            `${copy.file} stays inactive until it is deleted: remove ${old.file} in wp-admin, then activate ${copy.slug}.`,
        )
      }
    }, {concurrency: 1})

    return kept
  }

  private result(
    diff: PluginDiff,
    opts: {
      activated?: string[]
      includeCollisions: boolean
      pruned: string[]
      pruneSkipped: string[]
      removed: string[]
      status: PushResult['status']
    },
  ): PushResult {
    const collisionSlugs = opts.includeCollisions ? diff.collisions.map((c) => c.slug) : []
    return {
      activated: opts.activated ?? diff.toActivate.map((a) => a.slug),
      deactivated: diff.toDeactivate.map((a) => a.slug),
      installed: [...diff.toInstall.map((a) => a.slug), ...collisionSlugs],
      pinned: diff.toPin.map((p) => p.slug),
      pruneSkipped: opts.pruneSkipped,
      pruned: opts.pruned,
      removed: opts.removed,
      status: opts.status,
    }
  }

  // --prune only deactivates plugins WordPress.org knows. Premium and zip plugins can't be
  // managed by Loopress, and a lookup that fails is doubt: both are skipped, never deactivated.
  private async splitPrunable(slugs: string[]): Promise<{pruneSkipped: string[]; toPrune: string[]}> {
    const lookups = await Promise.all(
      slugs.map(async (slug): Promise<{slug: string; status: 'failed' | 'known' | 'missing'}> => {
        try {
          const info = await requestPluginInfo(slug)
          return {slug, status: info !== null && !isClosed(info) ? 'known' : 'missing'}
        } catch {
          return {slug, status: 'failed'}
        }
      }),
    )
    const pruneSkipped: string[] = []
    const toPrune: string[] = []
    for (const {slug, status} of lookups) {
      if (status === 'known') {
        toPrune.push(slug)
        continue
      }

      pruneSkipped.push(slug)
      this.log(
        status === 'failed'
          ? `skipped ${slug}: could not check WordPress.org, left untouched`
          : `skipped ${slug}: not on WordPress.org, Loopress doesn't manage it`,
      )
    }

    return {pruneSkipped, toPrune}
  }

  private async sync(intent: SyncIntent, force: boolean): Promise<SyncResponse> {
    try {
      return await this.wp.post<SyncResponse>(
        'loopress/v1/composer/sync',
        {force, intent, lock: null},
        {timeoutMs: SYNC_TIMEOUT_MS},
      )
    } catch (error) {
      const collisions = parseCollisions(error)
      if (collisions) {
        this.error(
          `The site rejected the push: ${collisions.map((c) => c.slug).join(', ')} installed outside Loopress. Re-run with \`--force\`, keeping the other flags you passed.`,
        )
      }

      throw error
    }
  }
}

// The dependency slugs not installed at all when WordPress refused an activation over unmet
// `Requires Plugins` (empty when they are only inactive), or null for any other error. The REST
// controller adds `{status: 500}` as the error data, which pushes activate_plugin()'s own data
// (`{not_installed, inactive}`) into `additional_data`.
function missingDependencies(error: unknown): null | string[] {
  const body = parseBody(responseOf(causeOf(error)).body)
  if (body.code !== 'plugin_missing_dependencies') return null
  const data = [body.data, ...(Array.isArray(body.additional_data) ? (body.additional_data as unknown[]) : [])]
  return data.flatMap((d) => (isRecord(d) && isRecord(d.not_installed) ? Object.keys(d.not_installed) : []))
}

// The WordPress plugin id of each slug, read after sync() has installed it: a plugin the diff
// saw as missing (or as an unmanaged copy) has no id, or the wrong one, before that.
function filesFor(slugs: string[], installed: InstalledPlugin[]): Plugin[] {
  return slugs.flatMap((slug) => {
    const match = preferredCopy(installed.filter((p) => p.slug === slug), slug)
    return match ? [{file: match.file, slug}] : []
  })
}

function isNoop(diff: PluginDiff, toPrune: string[]): boolean {
  return (
    diff.toInstall.length === 0 &&
    diff.toPin.length === 0 &&
    diff.toActivate.length === 0 &&
    diff.toDeactivate.length === 0 &&
    diff.toRemove.length === 0 &&
    diff.collisions.length === 0 &&
    toPrune.length === 0
  )
}

function logPlan(cmd: Push, diff: PluginDiff, prune: string[]): void {
  const section = (label: string, lines: string[]): void => {
    if (lines.length === 0) return
    cmd.log(`\n${label} (${lines.length}):`)
    for (const line of lines) cmd.log(`  ${line}`)
  }

  section(
    'To install',
    diff.toInstall.map((a) => `+ ${a.slug} ${a.version}`),
  )
  // Only with --force: without it, a collision has already refused the push.
  section(
    'To take over',
    diff.collisions.map((c) => `! ${c.slug} (installed outside Loopress)`),
  )
  section(
    'To re-pin',
    diff.toPin.map((p) => `~ ${p.slug} ${p.from} to ${p.to}`),
  )
  section(
    'To activate',
    diff.toActivate.map((a) => `↑ ${a.slug}`),
  )
  section(
    'To deactivate',
    diff.toDeactivate.map((a) => `↓ ${a.slug}`),
  )
  section(
    'To uninstall',
    diff.toRemove.map((s) => `- ${s}`),
  )
  section(
    'To deactivate (--prune)',
    prune.map((s) => `⊘ ${s}`),
  )
}

function isClosed(info: Record<string, unknown>): boolean {
  return info.error === 'closed'
}
