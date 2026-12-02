import {Flags} from '@oclif/core'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {fetchLibraryCollisions, formatLibraryCollision, LIBRARY_COLLISION_HINT, type LibraryCollision} from '../../lib/library-collisions.js'
import {composerProvider} from '../../lib/lockfile-rollback.js'
import {errorMessage} from '../../lib/narrow.js'
import {PushCommand} from '../../lib/push-command.js'
import {isLocalEnvironment, isTimeoutError} from '../../lib/wp-client.js'
import {assertNoWpackagist, librariesIntent, parseComposerJson, requireToInstall} from '../../utils/composer.js'
import {
  type LockDriftEntry,
  parseCollisions,
  SYNC_TIMEOUT_MS,
  type SyncResponse,
} from '../../utils/plugin-sync.js'

type PushResult = {
  collisions: LibraryCollision[]
  hasLock: boolean
  lockDrift: LockDriftEntry[]
  packageCount: number
  status: 'dry-run' | 'success'
}

export default class ComposerPush extends PushCommand {
  static override description = 'Push the PHP libraries of composer.json to WordPress and run Composer to resolve and install them. Plugins and themes are declared in loopress.json'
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
    const require = requireToInstall(parsed, isLocalEnvironment(this.siteConfig))
    const packageCount = Object.keys(require).length
    const intent = librariesIntent(require)

    const hasLock = existsSync(composerLockPath)
    // The server resolves composer.json itself; it never installs from this lock (a crafted
    // lock could point package downloads at arbitrary hosts). It is sent only so the server
    // can report which pinned versions its own resolution moved. `lps composer pull` brings
    // the resolved lock back.
    const lock = hasLock ? await readFile(composerLockPath, 'utf8') : null

    this.log(`Pushing composer.json (${packageCount} ${packageCount === 1 ? 'package' : 'packages'}) to ${url}`)
    if (lock) this.log('  + composer.lock sent for drift comparison (the server resolves versions from composer.json)')

    if (this.dryRun) return {collisions: [], hasLock, lockDrift: [], packageCount, status: 'dry-run'}

    const beforeState = await this.readStateForSnapshot(composerProvider)
    this.log('Running Composer on the server, this can take a few minutes...')

    let response: SyncResponse
    try {
      response = await this.wp.post<SyncResponse>(
        'loopress/v1/composer/sync',
        {force, intent, lock},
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

    if (response.output.trim()) this.log(response.output.trim())
    this.log('Composer run completed on the server.')

    const lockDrift = response.lockDrift ?? []
    this.reportLockDrift(lockDrift)

    // Read in a new request: the one that ran Composer still has the previous vendor/ loaded.
    const collisions = (await fetchLibraryCollisions(this.wp)) ?? []
    this.reportCollisions(collisions)

    await this.writeAfterPushSnapshot(composerProvider, '', beforeState)
    await this.recordSuccess()

    return {collisions, hasLock, lockDrift, packageCount, status: 'success'}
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
}
