import {Flags} from '@oclif/core'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'

import type {ResourceState} from '../../core/diff-state.js'

import {confirmUninstall} from '../../adapters/prompts/interactive.js'
import {fetchLibraryCollisions, formatLibraryCollision, LIBRARY_COLLISION_HINT, type LibraryCollision} from '../../adapters/wordpress/library-collisions.js'
import {isLocalEnvironment, isTimeoutError} from '../../adapters/wordpress/wp-client.js'
import {type PushChange, pushChanges, PushCommand} from '../../core/push-command.js'
import {assertNoWpackagist, composerIntent, type ComposerJson, droppedLibraries, parseComposerJson, requireToInstall, siteLibraryCount} from '../../resources/dependencies/composer.js'
import {composerProvider} from '../../resources/dependencies/lockfile.js'
import {
  type LockDriftEntry,
  parseCollisions,
  SYNC_TIMEOUT_MS,
  type SyncIntent,
  type SyncResponse,
} from '../../resources/dependencies/sync.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'
import {uninstallNotice} from '../../utils/uninstall-notice.js'

type PushResult = {
  collisions: LibraryCollision[]
  hasLock: boolean
  lockDrift: LockDriftEntry[]
  packageCount: number
  removed: string[]
  status: 'dry-run' | 'success'
}

export default class ComposerPush extends PushCommand {
  static override description = 'Push composer.json to WordPress and install its PHP libraries'
  static override enableJsonFlag = true
  static override examples = ['$ lps composer push', '$ lps composer push --dry-run']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
    force: Flags.boolean({default: false, description: 'Allow downgrades and take over plugins/themes installed outside Loopress'}),
  }

  async run(): Promise<PushResult> {
    const {url} = this.siteConfig
    const {flags} = await this.parse(ComposerPush)
    const {force} = flags

    const composerJsonPath = join(process.cwd(), this.rootDir, 'composer.json')
    const composerLockPath = join(process.cwd(), this.rootDir, 'composer.lock')

    if (!existsSync(composerJsonPath)) {
      this.error(`No composer.json found at ${composerJsonPath}. Run \`lps composer init\` first.`)
    }

    await assertNoWpackagist(composerJsonPath).catch((error: unknown) => this.error(errorMessage(error)))
    const parsed = parseComposerJson(await readFile(composerJsonPath, 'utf8'))
    await this.assertLocalTypeMatchesSite()
    const includeDev = isLocalEnvironment(this.siteConfig)
    const {dev, require} = requireToInstall(parsed, includeDev)
    const packageCount = Object.keys({...require, ...dev}).length
    const intent = composerIntent(parsed, includeDev)

    const hasLock = existsSync(composerLockPath)
    // The server resolves composer.json itself; it never installs from this lock (a crafted
    // lock could point package downloads at arbitrary hosts). It is sent only so the server
    // can report which pinned versions its own resolution moved. `lps composer pull` brings
    // the resolved lock back.
    const lock = hasLock ? await readFile(composerLockPath, 'utf8') : null

    this.log(`Pushing composer.json (${packageCount} ${packageCount === 1 ? 'package' : 'packages'}) to ${url}`)
    if (lock) this.log('  + composer.lock sent for drift comparison (the server resolves versions from composer.json)')

    const beforeState = this.dryRun ? await this.previewRemote(composerProvider, '') : await this.readStateForSnapshot(composerProvider)
    // A real push needs the site's manifest to know what it removes: no read, no push.
    if (!this.dryRun && typeof beforeState?.get('composer.json') !== 'string') {
      this.error("Could not read the site's composer.json, so what this push removes is unknown. Nothing was changed.")
    }

    const removed = this.planRemovals(beforeState?.get('composer.json'), parsed, includeDev)
    if (this.dryRun) {
      if (removed.length > 0) this.warn(uninstallNotice('PHP library', removed))
      return {collisions: [], hasLock, lockDrift: [], packageCount, removed, status: 'dry-run'}
    }

    // The site already has this composer.json and composer.lock (the `lps diff` comparison):
    // running Composer again would only reinstall the same packages. --force still runs it, to
    // take over what was installed outside Loopress.
    const changes = await this.plan(beforeState)
    const inSync = !force && changes.length > 0 && changes.every((change) => change.status === 'unchanged')
    if (inSync) {
      this.countPush(0, 1)
      this.log('composer.json and composer.lock already match the site, Composer not run.')
    } else {
      this.countPush(1)
    }

    if (!(await confirmUninstall(removed, this.yes))) this.error('Aborted.')

    let collisions: LibraryCollision[] = []
    let lockDrift: LockDriftEntry[] = []
    await this.applyPush({beforeState, changes, dir: '', failed: (count) => `${pluralize(count, 'file')} failed to push.`, provider: composerProvider}, async () => {
      await this.writePlannedAll(async () => {
        this.log('Running Composer on the server, this can take a few minutes...')

        const response = await this.runComposer({force, intent, lock})

        if (response.output.trim()) this.log(response.output.trim())
        this.log('Composer run completed on the server.')

        lockDrift = response.lockDrift ?? []
        this.reportLockDrift(lockDrift)

        // Read in a new request: the one that ran Composer still has the previous vendor/ loaded.
        collisions = (await fetchLibraryCollisions(this.wp)) ?? []
        this.reportCollisions(collisions)
      }, force)
    })

    return {collisions, hasLock, lockDrift, packageCount, removed, status: 'success'}
  }

  // The site's files against the local ones (composerProvider). Best effort: a local file that
  // cannot be read plans nothing, and only costs a Composer run.
  private async plan(siteState: ResourceState | undefined): Promise<PushChange[]> {
    if (!siteState) return []
    try {
      const root = resolve(process.cwd(), this.rootDir)
      const files = await composerProvider.local(root, () => {/* no progress output */})
      const local = composerProvider.matchSite?.(files, siteState) ?? files
      return pushChanges(local, siteState, {mirror: true})
    } catch {
      return []
    }
  }

  // What this push removes from the site, read from its composer.json (a read, so the dry run
  // lists it too). A local file with no `require` while the site has libraries is a typo more
  // likely than a wish: refused, naming the key.
  private planRemovals(siteJson: unknown, parsed: ComposerJson, includeDev: boolean): string[] {
    if (typeof siteJson !== 'string') return []
    const libraries = siteLibraryCount(siteJson, includeDev)
    if (!('require' in parsed) && libraries > 0) {
      this.error(
        `composer.json has no "require" key but the site has ${pluralize(libraries, 'library', 'libraries')}: pushing it would remove them all. ` +
          'Check the spelling of "require", or write "require": {} to remove every library on purpose.',
      )
    }

    const removed = droppedLibraries(siteJson, parsed, includeDev)
    if (removed.length > 0) this.log(`${this.dryRun ? '[dry-run] Would remove' : 'Removing'} from the site: ${removed.join(', ')}`)
    return removed
  }

  // Another plugin's copy of a library answers first, so the version just installed is not the
  // one hooks and routes run. A warning: the push itself succeeded.
  private reportCollisions(collisions: LibraryCollision[]): void {
    if (collisions.length === 0) return

    this.log('')
    const subject = collisions.length === 1 ? 'A library is' : `${collisions.length} libraries are`
    this.warn(`${subject} served by another copy on this site:`)
    for (const collision of collisions) this.log(`  ${formatLibraryCollision(collision)}`)
    this.log(LIBRARY_COLLISION_HINT)
  }

  // The server resolves composer.json from scratch and never installs from the uploaded lock,
  // so a project that committed a lock can see versions move. Spell out exactly what changed
  // and point at `lps composer pull` to bring the resolved lock back locally.
  private reportLockDrift(lockDrift: LockDriftEntry[]): void {
    if (lockDrift.length === 0) return

    this.log('')
    this.log(
      `The server resolved ${lockDrift.length} ${lockDrift.length === 1 ? 'package' : 'packages'} to a different version than your local composer.lock:`,
    )
    for (const {from, name, to} of lockDrift) {
      this.log(`  ${name}: ${from ?? '(absent)'} -> ${to ?? '(removed)'}`)
    }

    this.log('Run `lps composer pull` to update your local composer.json and composer.lock.')
  }

  // Composer runs on the server; a collision or a timeout gets its own message.
  private async runComposer(body: {force: boolean; intent: SyncIntent; lock: null | string}): Promise<SyncResponse> {
    try {
      return await this.wp.post<SyncResponse>(
        'loopress/v1/composer/sync',
        body,
        {timeoutMs: SYNC_TIMEOUT_MS},
      )
    } catch (error) {
      if (parseCollisions(error)) {
        this.error('Plugins or themes are installed outside Loopress. Re-run with --force to take them over.')
      }

      if (isTimeoutError(error)) {
        this.error(`${errorMessage(error)} The Composer run may still be in progress on the server.`)
      }

      throw error
    }
  }
}
