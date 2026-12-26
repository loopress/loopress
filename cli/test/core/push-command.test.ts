import {confirm} from '@inquirer/prompts'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLastSeen, writeLastSeen} from '../../src/adapters/state/last-seen.js'
import {listSnapshots, readSnapshot, writeSnapshot} from '../../src/adapters/state/snapshot-store.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {ChangedDuringPushError, pushChanges, PushCommand} from '../../src/core/push-command.js'
import {type ResourceStateProvider} from '../../src/core/resource-state.js'
import {menuStateProvider} from '../../src/resources/menu/state.js'
import {type EnvironmentConfig} from '../../src/types/config.js'

vi.mock('../../src/utils/ci.js', () => ({isCi: () => Boolean(process.env.CI), isKnownCiProvider: () => true}))
vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
}))

// Tests run without a TTY; keep that default and flip to true only in the tests that cover
// the interactive confirmation path.
const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({
  isInteractive: () => interactive.value,
}))

const SITE: EnvironmentConfig = {addedAt: '2024-01-01', name: 'test', type: 'staging', url: 'https://example.com'}
const PRODUCTION: EnvironmentConfig = {addedAt: '2024-01-01', name: 'production', type: 'production', url: 'https://acme.com'}

class TestPush extends PushCommand {
  calls: Array<'failure' | 'success'> = []

  protected override async recordDeployment(status: 'failure' | 'success'): Promise<void> {
    this.calls.push(status)
  }

  async run(): Promise<void> {}

  setId(value: string) {
    this.id = value
  }

  setOverwrite(value: boolean) {
    this.overwrite = value
  }

  setProductionConfirmed(value: boolean) {
    this.productionConfirmed = value
  }

  setRootDir(rootDir: string) {
    this.localConfig = {rootDir}
  }

  setup(dryRun: boolean, siteConfig?: EnvironmentConfig) {
    this.dryRun = dryRun
    // Left unset when omitted, the state catch() sees when init() failed early.
    if (siteConfig) this.siteConfig = siteConfig
  }

  setYes(value: boolean) {
    this.yes = value
  }

  // `a` is written, every other item finds itself changed on the site since the push read it.
  async testApplyRefusingChanged(provider: ResourceStateProvider, dir: string, beforeState: ResourceState, items: string[]) {
    await this.applyPush({beforeState, dir, failed: (count) => `${count} failed.`, provider}, async () => {
      await this.writePlanned({
        id: (item: string) => item,
        items,
        write: async (item: string) => {
          if (item !== 'a') this.reportTaskFailure(`${item} changed`, new ChangedDuringPushError(`${item} changed`))
        },
      })
    })
  }

  async testCaptureBeforePushState(provider: ResourceStateProvider, dir: string, writes?: (id: string) => boolean, prunes?: (id: string) => boolean) {
    return this.captureBeforePushState(provider, dir, writes, prunes)
  }

  async testCatch(err: Error) {
    try {
      await this.catch(err)
    } catch {}
  }

  async testGuard() {
    await this.guardProductionPush()
  }

  testInSync(): boolean {
    return this.inSync
  }

  async testRecordSuccess() {
    await this.recordSuccess()
  }

  testSkipUnchanged(items: string[]): string[] {
    return this.skipUnchanged(items, (item) => item, 'snippets')
  }

  async testWriteAfterPushSnapshot(provider: ResourceStateProvider, dir: string, beforeState: ResourceState | undefined) {
    await this.writeAfterPushSnapshot(provider, dir, beforeState, [])
  }
}

function make(dryRun: boolean, siteConfig?: EnvironmentConfig): TestPush {
  const cmd = new TestPush([], {} as never)
  cmd.setup(dryRun, siteConfig)
  return cmd
}

// A minimal stand-in ResourceStateProvider, just enough for snapshotBeforePush() to call
// remote()/local() and hand the results to writeSnapshot().
function fakeProvider(options: {
  local?: () => Promise<Map<string, unknown>>
  remote?: () => Promise<Map<string, unknown>>
}): ResourceStateProvider {
  return {
    dirKind: 'snippet',
    local: options.local ?? (async () => new Map([['1', {name: 'local'}]])),
    remote: options.remote ?? (async () => new Map([['1', {name: 'remote'}]])),
    resource: 'snippet',
    title: 'Snippets',
  }
}

describe('PushCommand', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    interactive.value = false
  })

  describe('guardProductionPush()', () => {
    it('lets non-production environments through silently', async () => {
      const cmd = make(false, SITE)

      await cmd.testGuard()

      expect(confirm).not.toHaveBeenCalled()
    })

    it('refuses a production push without --yes outside a TTY', async () => {
      const cmd = make(false, PRODUCTION)

      await expect(cmd.testGuard()).rejects.toThrow(/production.*--yes/u)
    })

    it('matches the environment name case-insensitively', async () => {
      const cmd = make(false, {...PRODUCTION, name: 'Production'})

      await expect(cmd.testGuard()).rejects.toThrow(/production.*--yes/u)
    })

    it('lets a production push through with --yes without prompting', async () => {
      const cmd = make(false, PRODUCTION)
      cmd.setYes(true)

      await cmd.testGuard()

      expect(confirm).not.toHaveBeenCalled()
    })

    it('lets a production push through without prompting when an aggregate command already confirmed it', async () => {
      interactive.value = true
      const cmd = make(false, PRODUCTION)
      cmd.setProductionConfirmed(true)

      await cmd.testGuard()

      expect(confirm).not.toHaveBeenCalled()
    })

    it('is skipped on dry-run', async () => {
      const cmd = make(true, PRODUCTION)

      await cmd.testGuard()

      expect(confirm).not.toHaveBeenCalled()
    })

    it('asks in a TTY and proceeds when accepted', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      const cmd = make(false, PRODUCTION)

      await cmd.testGuard()

      expect(confirm).toHaveBeenCalledWith({default: true, message: 'Push to production (https://acme.com)?'})
    })

    it('asks in a TTY and aborts when declined', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(false)
      const cmd = make(false, PRODUCTION)

      await expect(cmd.testGuard()).rejects.toThrow('Aborted.')
    })

    it('does not record a failure deployment when the guard refused', async () => {
      const cmd = make(false, PRODUCTION)

      await expect(cmd.testGuard()).rejects.toThrow()
      await cmd.testCatch(new Error('refused'))

      expect(cmd.calls).toEqual([])
    })
  })

  describe('recordSuccess()', () => {
    it('records success when dryRun is false', async () => {
      const cmd = make(false, SITE)
      await cmd.testRecordSuccess()
      expect(cmd.calls).toEqual(['success'])
    })

    it('does not record when dryRun is true', async () => {
      const cmd = make(true, SITE)
      await cmd.testRecordSuccess()
      expect(cmd.calls).toHaveLength(0)
    })
  })

  describe('catch()', () => {
    it('records failure when dryRun is false', async () => {
      const cmd = make(false, SITE)
      await cmd.testCatch(new Error('boom'))
      expect(cmd.calls).toEqual(['failure'])
    })

    it('does not record when dryRun is true', async () => {
      const cmd = make(true, SITE)
      await cmd.testCatch(new Error('boom'))
      expect(cmd.calls).toHaveLength(0)
    })

    it('does not record when siteConfig is not set', async () => {
      const cmd = make(false)
      await cmd.testCatch(new Error('boom'))
      expect(cmd.calls).toHaveLength(0)
    })
  })

  describe('captureBeforePushState() outside-edit check', () => {
    let rootDir: string

    beforeEach(() => {
      rootDir = mkdtempSync(join(tmpdir(), 'lps-push-command-outside-edit-'))
    })

    afterEach(() => {
      rmSync(rootDir, {force: true, recursive: true})
    })

    // The state the last push from this machine left on the site.
    async function lastPushLeft(state: Array<[string, unknown]>) {
      await writeSnapshot({afterState: new Map(state), beforeState: new Map(), environment: 'test', resource: 'snippet', rootDir})
    }

    async function capture(options: {local: Array<[string, unknown]>; overwrite?: boolean; prunes?: (id: string) => boolean; remote: Array<[string, unknown]>; writes?: (id: string) => boolean}) {
      const cmd = make(false, SITE)
      cmd.setRootDir(rootDir)
      cmd.setOverwrite(options.overwrite ?? false)
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {}
      const provider = fakeProvider({local: async () => new Map(options.local), remote: async () => new Map(options.remote)})
      return cmd.testCaptureBeforePushState(provider, rootDir, options.writes, options.prunes)
    }

    it('refuses to overwrite an item changed on the site since the last push', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])

      await expect(capture({local: [['1', {name: 'pushed'}]], remote: [['1', {name: 'edited in wp-admin'}]]})).rejects.toThrow(
        /outside Loopress since the last push \(.*overwrite: 1\. .*--overwrite/u,
      )
    })

    // A pull brings the site's edit into the files and moves the baseline: no stop on the next push.
    it('compares with what the last pull saw, not only the last push', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['1'], state: new Map([['1', {name: 'edited in wp-admin'}]])})

      await expect(capture({local: [['1', {name: 'edited locally after pull'}]], remote: [['1', {name: 'edited in wp-admin'}]]})).resolves.toBeDefined()
      await expect(capture({local: [['1', {name: 'mine'}]], remote: [['1', {name: 'edited again in wp-admin'}]]})).rejects.toThrow(/outside Loopress/u)
    })

    it('checks after a pull even when this machine never pushed', async () => {
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['1'], state: new Map([['1', {name: 'pulled'}]])})

      await expect(capture({local: [['1', {name: 'mine'}]], remote: [['1', {name: 'edited in wp-admin'}]]})).rejects.toThrow(/outside Loopress/u)
    })

    it('refuses to bring back an item deleted on the site since the last push, unless --overwrite', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])
      const deleted = {local: [['1', {name: 'pushed'}]] as Array<[string, unknown]>, remote: []}

      await expect(capture(deleted)).rejects.toThrow(/outside Loopress since the last push .*overwrite: 1 \(deleted on the site\)\./u)
      await expect(capture({...deleted, overwrite: true})).resolves.toBeDefined()
    })

    it('refuses to bring back an item deleted on the site since the last pull', async () => {
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['1'], state: new Map([['1', {name: 'pulled'}]])})

      await expect(capture({local: [['1', {name: 'pulled'}]], remote: []})).rejects.toThrow(/overwrite: 1 \(deleted on the site\)/u)
    })

    // `lps <resource> rm` leaves the local file and a snapshot of the site without the item.
    it('lets the push bring back an item this machine removed with rm', async () => {
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['1'], state: new Map([['1', {name: 'pushed'}]])})
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      await lastPushLeft([])

      await expect(capture({local: [['1', {name: 'pushed'}]], remote: []})).resolves.toBeDefined()
    })

    // A PHP file too large for the site to send back is listed without its content.
    it('ignores a site entry whose content it cannot read', async () => {
      await lastPushLeft([])

      await expect(capture({local: [['big', '<?php']], remote: [['big', undefined]]})).resolves.toBeDefined()
    })

    it('lets the push through once the site change was pulled into the local files', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])

      const state = await capture({local: [['1', {name: 'edited in wp-admin'}]], remote: [['1', {name: 'edited in wp-admin'}]]})

      expect(state).toEqual(new Map([['1', {name: 'edited in wp-admin'}]]))
    })

    it('lets a local change through when the site is as the last push left it', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])

      await expect(capture({local: [['1', {name: 'edited locally'}]], remote: [['1', {name: 'pushed'}]]})).resolves.toBeDefined()
    })

    it('ignores an item added on the site only, which an additive push never touches', async () => {
      await lastPushLeft([])

      await expect(capture({local: [], remote: [['2', {name: 'added in wp-admin'}]]})).resolves.toBeDefined()
    })

    // A pruning push (hooks, routes) after a teammate's push that this machine never pulled.
    it('refuses to prune an item added since this machine last pulled, even when a newer push snapshot is the baseline', async () => {
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['1'], state: new Map([['1', {name: 'pulled'}]])})
      await new Promise((resolve) => {
        setTimeout(resolve, 5)
      })
      await lastPushLeft([['1', {name: 'pulled'}], ['teammate', {name: 'pushed by a teammate'}]])
      const remote: Array<[string, unknown]> = [['1', {name: 'pulled'}], ['teammate', {name: 'pushed by a teammate'}]]

      await expect(capture({local: [['1', {name: 'pulled'}]], prunes: () => true, remote})).rejects.toThrow(/overwrite: teammate\./u)
      await expect(capture({local: [['1', {name: 'pulled'}]], remote})).resolves.toBeDefined()
      await expect(capture({local: [], prunes: () => true, remote})).resolves.toBeDefined()
    })

    // Listed without its content (too large): no comparison, but its deletion can't be undone.
    it('refuses to prune an unreadable file added on the site since the baseline', async () => {
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['1'], state: new Map([['1', {name: 'pulled'}]])})

      await expect(capture({local: [['1', {name: 'pulled'}]], prunes: () => true, remote: [['1', {name: 'pulled'}], ['big', undefined]]})).rejects.toThrow(/overwrite: big\./u)
    })

    it('prunes as before with no record of its own: a fresh checkout mirrors the project', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])

      await expect(capture({local: [['1', {name: 'pushed'}]], prunes: () => true, remote: [['1', {name: 'pushed'}], ['2', {name: 'other'}]]})).resolves.toBeDefined()
    })

    it('checks only the items this push writes when narrowed', async () => {
      await lastPushLeft([['1', {name: 'pushed'}], ['2', {name: 'pushed'}]])

      await expect(
        capture({
          local: [['1', {name: 'pushed'}], ['2', {name: 'pushed'}]],
          writes: (id) => id === '1',
          remote: [['1', {name: 'pushed'}], ['2', {name: 'edited in wp-admin'}]],
        }),
      ).resolves.toBeDefined()
    })

    it('only warns on a dry run', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])
      const cmd = make(true, SITE)
      cmd.setRootDir(rootDir)
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {}
      const warn = vi.spyOn(cmd, 'warn').mockImplementation((input) => input)
      const provider = fakeProvider({local: async () => new Map([['1', {name: 'pushed'}]]), remote: async () => new Map([['1', {name: 'edited'}]])})

      await expect(cmd.testCaptureBeforePushState(provider, rootDir)).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('this push would overwrite: 1.'))
    })

    it('skips the check with --overwrite', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])

      await expect(capture({local: [['1', {name: 'pushed'}]], overwrite: true, remote: [['1', {name: 'edited'}]]})).resolves.toBeDefined()
    })

    describe('with no baseline on this machine (CI)', () => {
      const lastPush = {appPassword: 'CI', at: new Date(Date.now() - 2 * 86_400_000).toISOString()}

      async function ci(options: {get: (path: string) => Promise<unknown>; local?: Array<[string, unknown]>; overwrite?: boolean; remote?: Array<[string, unknown]>}) {
        const cmd = make(false, SITE)
        cmd.setRootDir(rootDir)
        cmd.setId('snippet:push')
        cmd.setOverwrite(options.overwrite ?? false)
        const warn = vi.spyOn(cmd, 'warn').mockImplementation(() => cmd as never)
        ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: options.get}
        const provider = fakeProvider({local: async () => new Map(options.local ?? [['1', {name: 'mine'}]]), remote: async () => new Map(options.remote ?? [['1', {name: 'site'}]])})
        return {promise: cmd.testCaptureBeforePushState(provider, rootDir), warn}
      }

      const log = (drift: boolean | null | undefined) => async () => ({resources: [{drift, lastPush, resource: 'snippet:push'}]})

      it('refuses when the resource drifted and the push changes an object', async () => {
        const {promise} = await ci({get: log(true)})
        await expect(promise).rejects.toThrow(/Snippets changed on https:\/\/example\.com since the last push \(2 days ago, from "CI"\)\. Run `lps snippet pull` .*--overwrite/u)
      })

      it('goes on when the push changes nothing', async () => {
        const {promise} = await ci({get: log(true), local: [['1', {name: 'same'}]], remote: [['1', {name: 'same'}]]})
        await expect(promise).resolves.toBeDefined()
      })

      it('refuses when the resource drifted and the push only prunes', async () => {
        const cmd = make(false, SITE)
        cmd.setRootDir(rootDir)
        cmd.setId('snippet:push')
        ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: log(true)}
        const same: Array<[string, unknown]> = [['1', {name: 'same'}]]
        const provider = fakeProvider({local: async () => new Map(same), remote: async () => new Map([...same, ['added', {name: 'on site'}]])})

        await expect(cmd.testCaptureBeforePushState(provider, rootDir, undefined, () => true)).rejects.toThrow(/This push would delete: added\..*--overwrite/u)
      })

      it('goes on without drift', async () => {
        await expect((await ci({get: log(false)})).promise).resolves.toBeDefined()
      })

      it('refuses when the push log does not report changes', async () => {
        await expect((await ci({get: log(undefined)})).promise).rejects.toThrow(/cannot be checked for changes made outside Loopress.*Update Loopress Full, or pass --overwrite/u)
      })

      it('goes on when the plugin says it cannot tell (a resource it has no fingerprint for)', async () => {
        await expect((await ci({get: log(null)})).promise).resolves.toBeDefined()
      })

      it('goes on for a site Loopress never pushed to', async () => {
        await expect((await ci({get: async () => ({resources: []})})).promise).resolves.toBeDefined()
        await expect((await ci({get: async () => ({resources: [{drift: null, resource: 'snippet:push'}]})})).promise).resolves.toBeDefined()
      })

      it('refuses when the push log route is missing, and passes with --overwrite', async () => {
        const missing = {async get() { throw new Error('404', {cause: {response: {statusCode: 404}}}) }}
        await expect((await ci(missing)).promise).rejects.toThrow(/cannot be checked for changes made outside Loopress: its Loopress plugin has no push log\. Update Loopress Full, or pass --overwrite\./u)
        await expect((await ci({...missing, overwrite: true})).promise).resolves.toBeDefined()
      })

      it('refuses when the request fails', async () => {
        const {promise} = await ci({async get() { throw new Error('timeout') }})
        await expect(promise).rejects.toThrow(/cannot be checked for changes made outside Loopress: timeout\./u)
      })

      it('only warns on a dry run', async () => {
        const cmd = make(true, SITE)
        cmd.setRootDir(rootDir)
        cmd.setId('snippet:push')
        const warn = vi.spyOn(cmd, 'warn').mockImplementation(() => cmd as never)
        ;(cmd as unknown as {wpClient: unknown}).wpClient = {async get() { throw new Error('timeout') }}
        const provider = fakeProvider({local: async () => new Map(), remote: async () => new Map()})
        await expect(cmd.testCaptureBeforePushState(provider, rootDir)).resolves.toBeUndefined()
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('cannot be checked'))
      })

      it('goes on with --overwrite', async () => {
        await expect((await ci({get: log(true), overwrite: true})).promise).resolves.toBeDefined()
      })

      const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
      const logged = (last: undefined | {appPassword?: string; at?: string}) => async () => ({
        resources: [{drift: false, lastPush: {}, resource: 'other:push'}, {drift: true, lastPush: last, resource: 'snippet:push'}],
      })

      // The title leaves the date out: Stryker finds a test again by its name.
      it.each([
        ['a minute', {appPassword: 'CI', at: ago(1)}, ' (1 minute ago, from "CI")'],
        ['minutes', {at: ago(5)}, ' (5 minutes ago)'],
        ['an hour', {at: ago(60)}, ' (1 hour ago)'],
        ['hours', {at: ago(180)}, ' (3 hours ago)'],
        ['an unreadable date', {at: 'not a date'}, ' (not a date)'],
        ['no date', {appPassword: 'laptop'}, ' (from "laptop")'],
        ['nothing', {}, ''],
      ])('says when and from where the last push came: %s', async (_name, last, since) => {
        const {promise} = await ci({get: logged(last)})
        await expect(promise).rejects.toThrow(
          `Snippets changed on https://example.com since the last push${since}. Run \`lps snippet pull\` to keep the change, or pass --overwrite.`,
        )
      })

      it('refuses when one of several items changes', async () => {
        const {promise} = await ci({get: log(true), local: [['1', {name: 'same'}], ['2', {name: 'mine'}]], remote: [['1', {name: 'same'}], ['2', {name: 'site'}]]})
        await expect(promise).rejects.toThrow(/since the last push/u)
      })

      it('names the pull of a nested topic', async () => {
        const cmd = make(false, SITE)
        cmd.setRootDir(rootDir)
        cmd.setId('theme:child:push')
        ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: async () => ({resources: [{drift: true, lastPush: {}, resource: 'theme:child:push'}]})}
        await expect(cmd.testCaptureBeforePushState(fakeProvider({}), rootDir)).rejects.toThrow('Run `lps theme child pull` to keep the change')
      })

      it('only warns about the drift on a dry run', async () => {
        const cmd = make(true, SITE)
        cmd.setRootDir(rootDir)
        cmd.setId('snippet:push')
        const warn = vi.spyOn(cmd, 'warn').mockReturnValue(cmd as never)
        ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: logged({})}
        await expect(cmd.testCaptureBeforePushState(fakeProvider({}), rootDir)).resolves.toBeUndefined()
        expect(warn).toHaveBeenCalledWith('Snippets changed on https://example.com since the last push. Run `lps snippet pull` to keep the change, or pass --overwrite.')
      })

      it('asks in a terminal before overwriting the drift', async () => {
        interactive.value = true
        vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
        const declined = await ci({get: logged({})})
        await expect(declined.promise).rejects.toThrow('Aborted.')
        expect(declined.warn).toHaveBeenCalledWith(expect.stringContaining('since the last push.'))
        expect(confirm).toHaveBeenCalledWith({default: false, message: 'Overwrite those changes?'})

        await expect((await ci({get: logged({})})).promise).resolves.toBeDefined()
      })

      it('says why it cannot check the push log', async () => {
        await expect((await ci({get: async () => ({resources: 'x'})})).promise).rejects.toThrow(
          'https://example.com cannot be checked for changes made outside Loopress: the push log has an unexpected format. Update Loopress Full, or pass --overwrite.',
        )
        await expect((await ci({get: log(undefined)})).promise).rejects.toThrow(
          'https://example.com cannot be checked for changes made outside Loopress: the push log does not report changes made on the site. Update Loopress Full, or pass --overwrite.',
        )
      })

      it('asks the push log once, within 5 seconds', async () => {
        const get = vi.fn(log(false))
        await (await ci({get})).promise
        expect(get).toHaveBeenCalledWith('loopress/v1/pushes', {timeoutMs: 5000})
      })

      it('refuses when the local files cannot be read for the check', async () => {
        const cmd = make(false, SITE)
        cmd.setRootDir(rootDir)
        cmd.setId('snippet:push')
        ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: logged({})}
        const provider = fakeProvider({
          async local() {
            throw new Error('boom')
          },
        })
        await expect(cmd.testCaptureBeforePushState(provider, rootDir)).rejects.toThrow(
          'Could not check for changes made on https://example.com outside Loopress: boom. Retry, or pass --overwrite.',
        )
      })

      describe('with a snapshot on the site', () => {
        const row = (after: Record<string, unknown>) => ({after, before: {}, createdAt: '2026-11-29T10:00:00Z', id: 4, payload: null, resource: 'snippet'})
        const site = (after: Record<string, unknown>) => async (path: string) =>
          path.startsWith('loopress/v1/snapshots?') ? {snapshots: [{createdAt: '2026-11-29T10:00:00Z', id: 4}]} : row(after)

        it('uses it as the baseline, not the push log', async () => {
          // The site still holds what the last push left: nothing was edited, whatever the log says.
          const {promise} = await ci({get: site({1: {name: 'site'}})})
          await expect(promise).resolves.toBeDefined()
        })

        it('refuses to overwrite what changed since that push', async () => {
          const {promise} = await ci({get: site({1: {name: 'pushed'}})})
          await expect(promise).rejects.toThrow(/Changed on https:\/\/example\.com outside Loopress .* would overwrite: 1/u)
        })
      })
    })

    it('skips the check when this machine never pushed to the environment', async () => {
      await expect(capture({local: [['1', {name: 'local'}]], remote: [['1', {name: 'remote'}]]})).resolves.toBeDefined()
    })

    // ACF's local side goes through the site: a timeout there must not let the push through unchecked.
    it('stops the push when the local side cannot be read after an earlier push', async () => {
      await lastPushLeft([['1', {name: 'pushed'}]])
      const cmd = make(false, SITE)
      cmd.setRootDir(rootDir)
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {}
      const local = vi.fn(async () => {
        throw new Error('timeout')
      })

      await expect(cmd.testCaptureBeforePushState(fakeProvider({local, remote: async () => new Map()}), rootDir)).rejects.toThrow(
        /Could not check for changes made on .* outside Loopress: timeout\. Retry, or pass --overwrite\./u,
      )
    })

    it('asks in a TTY, and aborts on no', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(false)
      await lastPushLeft([['1', {name: 'pushed'}]])

      await expect(capture({local: [['1', {name: 'pushed'}]], remote: [['1', {name: 'edited'}]]})).rejects.toThrow('Aborted.')
      expect(confirm).toHaveBeenCalledWith({default: false, message: 'Overwrite those changes?'})
    })

    it('asks in a TTY, and pushes on yes', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      await lastPushLeft([['1', {name: 'pushed'}]])

      await expect(capture({local: [['1', {name: 'pushed'}]], remote: [['1', {name: 'edited'}]]})).resolves.toBeDefined()
    })
  })

  describe('captureBeforePushState() / writeAfterPushSnapshot()', () => {
    let rootDir: string

    beforeEach(() => {
      rootDir = mkdtempSync(join(tmpdir(), 'lps-push-command-snapshot-'))
    })

    afterEach(() => {
      rmSync(rootDir, {force: true, recursive: true})
    })

    function makeWithClient(dryRun: boolean, siteConfig: EnvironmentConfig): TestPush {
      const cmd = make(dryRun, siteConfig)
      cmd.setRootDir(rootDir)
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {}
      return cmd
    }

    it('captureBeforePushState reads and returns the remote state', async () => {
      const cmd = makeWithClient(false, SITE)
      const remote = vi.fn(async () => new Map([['1', {name: 'on site now'}]]))

      const beforeState = await cmd.testCaptureBeforePushState(fakeProvider({remote}), rootDir)

      expect(remote).toHaveBeenCalledOnce()
      expect(beforeState).toEqual(new Map([['1', {name: 'on site now'}]]))
    })

    // The dry run's check against the site: the same read `lps diff` does, no snapshot.
    it('captureBeforePushState reads the site on a dry run but keeps no snapshot', async () => {
      const cmd = makeWithClient(true, SITE)
      const remote = vi.fn(async () => new Map())

      const beforeState = await cmd.testCaptureBeforePushState(fakeProvider({remote}), rootDir)

      expect(remote).toHaveBeenCalledOnce()
      expect(beforeState).toBeUndefined()
    })

    // `--overwrite` skips the outside-edit check: the dry run is all that tells a second edit from the first.
    it('captureBeforePushState lists another change on a dry run once the site changed again', async () => {
      const listChanges = async (onSite: string) => {
        const cmd = makeWithClient(true, SITE)
        cmd.setOverwrite(true)
        vi.spyOn(cmd, 'log').mockImplementation(() => {})
        await cmd.testCaptureBeforePushState(fakeProvider({local: async () => new Map([['1', 'mine']]), remote: async () => new Map([['1', onSite]])}), rootDir)
        return (cmd as unknown as {previewChanges: unknown[]}).previewChanges
      }

      const first = await listChanges('first edit')
      expect(first).toEqual([expect.objectContaining({id: '1', status: 'changed'})])
      expect(await listChanges('first edit')).toEqual(first)
      expect(await listChanges('second edit')).not.toEqual(first)
    })

    it('captureBeforePushState warns when a dry run cannot read the local files to list changes', async () => {
      const cmd = makeWithClient(true, SITE)
      const warn = vi.spyOn(cmd, 'warn').mockImplementation(() => '')
      const local = vi.fn(async () => {
        throw new Error('bad file')
      })

      await cmd.testCaptureBeforePushState(fakeProvider({local, remote: async () => new Map()}), rootDir)

      expect(warn).toHaveBeenCalledWith('Could not list what this push would change: bad file')
    })

    it('captureBeforePushState fails a dry run when the site refuses the read', async () => {
      const cmd = makeWithClient(true, SITE)

      await expect(
        cmd.testCaptureBeforePushState(
          fakeProvider({
            async remote() {
              throw new Error('ACF is not active')
            },
          }),
          rootDir,
        ),
      ).rejects.toThrow('The site would refuse this push: ACF is not active')
    })

    it('captureBeforePushState stops the push when the remote read fails', async () => {
      const cmd = makeWithClient(false, SITE)
      const provider = fakeProvider({
        async remote() {
          throw new Error('site unreachable')
        },
      })

      await expect(cmd.testCaptureBeforePushState(provider, rootDir)).rejects.toThrow(/site unreachable.*--overwrite to skip the check/u)
    })

    it('captureBeforePushState warns and returns undefined when the remote read fails under --overwrite', async () => {
      const cmd = makeWithClient(false, SITE)
      cmd.setOverwrite(true)
      const warn = vi.spyOn(cmd, 'warn').mockImplementation((input) => input)

      const beforeState = await cmd.testCaptureBeforePushState(
        fakeProvider({
          async remote() {
            throw new Error('site unreachable')
          },
        }),
        rootDir,
      )

      expect(beforeState).toBeUndefined()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('no rollback snapshot was saved'))
    })

    it('writeAfterPushSnapshot pairs beforeState with a fresh post-push remote read, not the local files', async () => {
      const cmd = makeWithClient(false, SITE)
      const beforeState = new Map([['1', {name: 'on site before'}]])
      // Deliberately different from what a naive "local files about to be pushed" read would
      // have shown, the exact case a server-assigned id or a readonly-skipped item produces:
      // what actually landed on the server is the only correct after-state.
      const remote = vi.fn(async () => new Map([['1', {name: 'on site after'}]]))
      const local = vi.fn(async () => new Map([['1', {name: 'never pushed, irrelevant'}]]))

      await cmd.testWriteAfterPushSnapshot(fakeProvider({local, remote}), rootDir, beforeState)

      expect(local).not.toHaveBeenCalled()
      expect(remote).toHaveBeenCalledOnce()
      const [snapshot] = await listSnapshots(rootDir, 'snippet', 'test')
      expect(snapshot?.environment).toBe('test')
    })

    it('writeAfterPushSnapshot records each item under its provider\'s last-seen key, else its id', async () => {
      const cmd = makeWithClient(false, SITE)
      const after = new Map<string, unknown>([['location/primary', {}], ['menu/main', {}]])
      const menu: ResourceStateProvider = {...menuStateProvider, remote: async () => after}
      await cmd.testWriteAfterPushSnapshot(menu, rootDir, new Map())
      expect((await readLastSeen(rootDir, 'menu', 'test'))?.keys).toEqual(new Set(['location/primary', 'main']))

      await cmd.testWriteAfterPushSnapshot(fakeProvider({remote: async () => new Map([['menu/x', {}]])}), rootDir, new Map())
      expect((await readLastSeen(rootDir, 'snippet', 'test'))?.keys).toEqual(new Set(['menu/x']))
    })

    it('readStateForSnapshot reads the site with no directory, and passes its warnings on', async () => {
      const cmd = makeWithClient(false, SITE)
      const warn = vi.spyOn(cmd, 'warn').mockImplementation((input) => input)
      const remote = vi.fn(async (_wp: unknown, onWarn: (message: string) => void, dir: string) => {
        onWarn(`read ${dir || 'nothing'}`)
        return new Map([['a', 1]])
      })
      const read = (cmd as unknown as {readStateForSnapshot(p: ResourceStateProvider): Promise<ResourceState | undefined>}).readStateForSnapshot.bind(cmd)

      expect(await read({...fakeProvider({}), remote})).toEqual(new Map([['a', 1]]))
      expect(warn).toHaveBeenCalledWith('read nothing')
    })

    it('readStateForSnapshot only warns when the site cannot be read, and reads nothing on a dry run', async () => {
      const read = async (cmd: TestPush) => (cmd as unknown as {readStateForSnapshot(p: ResourceStateProvider): Promise<ResourceState | undefined>}).readStateForSnapshot(
        fakeProvider({
          async remote() {
            throw new Error('down')
          },
        }),
      )
      const cmd = makeWithClient(false, SITE)
      const warn = vi.spyOn(cmd, 'warn').mockImplementation((input) => input)
      expect(await read(cmd)).toBeUndefined()
      expect(warn).toHaveBeenCalledWith('Could not read remote state for a rollback snapshot: down')

      const dry = makeWithClient(true, SITE)
      const dryWarn = vi.spyOn(dry, 'warn').mockImplementation((input) => input)
      expect(await read(dry)).toBeUndefined()
      expect(dryWarn).not.toHaveBeenCalled()
    })

    it('idsFromElsewhere is true only before the first push to this environment, never with --overwrite', async () => {
      const cmd = makeWithClient(false, SITE)
      cmd.setRootDir(rootDir)
      const check = async () => (cmd as unknown as {idsFromElsewhere(resource: string): Promise<boolean>}).idsFromElsewhere('snippet')
      expect(await check()).toBe(true)

      cmd.setOverwrite(true)
      expect(await check()).toBe(false)

      cmd.setOverwrite(false)
      await writeSnapshot({afterState: new Map(), beforeState: new Map(), environment: 'test', resource: 'snippet', rootDir})
      expect(await check()).toBe(false)
    })

    // A push that changed nothing must not push the last real change out of rollback's default target.
    it('writeAfterPushSnapshot stores no snapshot when the site is as it was, but refreshes the baseline', async () => {
      const cmd = makeWithClient(false, SITE)
      const state = new Map([['1', {name: 'same'}]])

      await cmd.testWriteAfterPushSnapshot(fakeProvider({remote: async () => new Map(state)}), rootDir, state)

      expect(await listSnapshots(rootDir, 'snippet', 'test')).toEqual([])
      expect((await readLastSeen(rootDir, 'snippet', 'test'))?.keys).toEqual(new Set(['1']))
    })

    // A cut connection or a broken body on the read after the writes must not cost the rollback point.
    it('writeAfterPushSnapshot reads the site again when the first read after the push fails', async () => {
      const cmd = makeWithClient(false, SITE)
      vi.spyOn(cmd, 'warn').mockImplementation((input) => input)
      const before = new Map([['1', {name: 'old'}]])
      const after = new Map([['1', {name: 'new'}]])
      const remote = vi.fn<() => Promise<Map<string, unknown>>>().mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValue(after)

      await cmd.testWriteAfterPushSnapshot(fakeProvider({remote}), rootDir, before)

      expect(remote).toHaveBeenCalledTimes(2)
      expect(await listSnapshots(rootDir, 'snippet', 'test')).toHaveLength(1)
      expect((await readLastSeen(rootDir, 'snippet', 'test'))?.keys).toEqual(new Set(['1']))
    })

    it('skipUnchanged leaves out what the site already holds, counting it in one line', async () => {
      const cmd = makeWithClient(false, SITE)
      const log = vi.spyOn(cmd, 'log').mockImplementation(() => {})
      const local = async () => new Map<string, unknown>([['1', {name: 'same'}], ['2', {name: 'new'}], ['3', {name: 'local'}]])
      const remote = async () => new Map<string, unknown>([['1', {name: 'same'}], ['3', {name: 'site'}]])

      await cmd.testCaptureBeforePushState(fakeProvider({local, remote}), rootDir)

      expect(cmd.testSkipUnchanged(['1', '2', '3'])).toEqual(['2', '3'])
      expect(log).toHaveBeenCalledWith('snippets: 1 unchanged')
      expect(cmd.testInSync()).toBe(false)
    })

    it('skipUnchanged reports the push in sync when every item is unchanged', async () => {
      const cmd = makeWithClient(false, SITE)
      vi.spyOn(cmd, 'log').mockImplementation(() => {})
      const state = async () => new Map<string, unknown>([['1', {name: 'same'}]])

      await cmd.testCaptureBeforePushState(fakeProvider({local: state, remote: state}), rootDir)

      expect(cmd.testSkipUnchanged(['1'])).toEqual([])
      expect(cmd.testInSync()).toBe(true)
    })

    // A false "changed" only costs a write, a false "unchanged" would lose a change.
    it('skipUnchanged keeps every item when the files cannot be compared', async () => {
      const cmd = makeWithClient(false, SITE)
      const local = async (): Promise<Map<string, unknown>> => {
        throw new Error('unreadable')
      }

      await cmd.testCaptureBeforePushState(fakeProvider({local, remote: async () => new Map([['1', {}]])}), rootDir)

      expect(cmd.testSkipUnchanged(['1'])).toEqual(['1'])
      expect(cmd.testInSync()).toBe(false)
    })

    it('skipUnchanged keeps every item on a dry run, whose preview lists them', async () => {
      const cmd = makeWithClient(true, SITE)
      vi.spyOn(cmd, 'log').mockImplementation(() => {})
      const state = async () => new Map<string, unknown>([['1', {name: 'same'}]])

      await cmd.testCaptureBeforePushState(fakeProvider({local: state, remote: state}), rootDir)

      expect(cmd.testSkipUnchanged(['1'])).toEqual(['1'])
    })

    // The edit a refused write left alone stays an outside change: the next push still refuses it,
    // and a rollback still sees it as drift.
    it('keeps the before-state of an item refused as changed during the push, in the snapshot and last-seen', async () => {
      const cmd = makeWithClient(false, SITE)
      const beforeState = new Map<string, unknown>([['a', {v: 'a0'}], ['b', {v: 'b0'}]])
      const remote = vi.fn(async () => new Map<string, unknown>([['a', {v: 'a1'}], ['b', {v: 'edited on the site'}], ['c', {v: 'created on the site'}]]))

      await expect(cmd.testApplyRefusingChanged(fakeProvider({remote}), rootDir, beforeState, ['a', 'b', 'c'])).rejects.toThrow('2 failed.')

      const snapshot = await readSnapshot(rootDir, 'snippet', 'test')
      expect(snapshot.afterState).toEqual({a: {v: 'a1'}, b: {v: 'b0'}})
      const lastSeen = await readLastSeen(rootDir, 'snippet', 'test')
      expect(lastSeen?.state?.get('b')).toEqual({v: 'b0'})
      expect(lastSeen?.state?.has('c')).toBe(false)
    })

    it('writeAfterPushSnapshot does nothing on a dry run', async () => {
      const cmd = makeWithClient(true, SITE)
      const remote = vi.fn(async () => new Map())

      await cmd.testWriteAfterPushSnapshot(fakeProvider({remote}), rootDir, new Map([['1', {}]]))

      expect(remote).not.toHaveBeenCalled()
      expect(await listSnapshots(rootDir, 'snippet', 'test')).toEqual([])
    })

    it('writeAfterPushSnapshot does nothing when beforeState is undefined (capture already failed or was a dry run)', async () => {
      const cmd = makeWithClient(false, SITE)
      const remote = vi.fn(async () => new Map())

      await cmd.testWriteAfterPushSnapshot(fakeProvider({remote}), rootDir, undefined)

      expect(remote).not.toHaveBeenCalled()
      expect(await listSnapshots(rootDir, 'snippet', 'test')).toEqual([])
    })

    it('writeAfterPushSnapshot warns instead of throwing when the post-push remote read fails', async () => {
      const cmd = makeWithClient(false, SITE)
      const warn = vi.spyOn(cmd, 'warn').mockImplementation((input) => input)

      await cmd.testWriteAfterPushSnapshot(
        fakeProvider({
          async remote() {
            throw new Error('site unreachable')
          },
        }),
        rootDir,
        new Map([['1', {}]]),
      )

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('site unreachable'))
      expect(await listSnapshots(rootDir, 'snippet', 'test')).toEqual([])
    })
  })
})

describe('pushChanges()', () => {
  const local: ResourceState = new Map<string, unknown>([
    ['a', {v: 1}],
    ['b', {v: 2}],
    ['c', {v: 3}],
  ])
  const remote: ResourceState = new Map<string, unknown>([
    ['a', {v: 1}],
    ['b', {v: 0}],
    ['site-only', {v: 9}],
  ])

  it('marks each local item created, changed or unchanged, leaving site-only items out', () => {
    expect(pushChanges(local, remote)).toEqual([
      {id: 'a', status: 'unchanged'},
      {id: 'b', status: 'changed'},
      {id: 'c', status: 'created'},
    ])
  })

  it('keeps only the items the push writes', () => {
    expect(pushChanges(local, remote, {writes: (id) => id === 'b'})).toEqual([{id: 'b', status: 'changed'}])
  })

  it('reports site-only items as removed for a push that mirrors the project', () => {
    expect(pushChanges(local, remote, {mirror: true})).toContainEqual({id: 'site-only', status: 'removed'})
  })
})
