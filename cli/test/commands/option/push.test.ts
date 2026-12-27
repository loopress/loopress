import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Push from '../../../src/commands/option/push.js'
import {type LocalOption} from '../../../src/resources/option/format.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {notFoundError} from '../../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

type PushInternals = {
  beforeState: Map<string, unknown> | undefined
  dryRun: boolean
  failedCount: number
  overwrite: boolean
  pushOption(option: LocalOption, task?: {output: string}): Promise<void>
  siteConfig: EnvironmentConfig
  wpClient: {get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>}
}

function makeCmd(): {cmd: PushInternals} {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  return {cmd: cmd as unknown as PushInternals}
}

// Mirrors WpClient.isNotFoundError()'s expected shape (see adapters/wordpress/wp-client.ts).
describe('option push', () => {
  describe('pushOption', () => {
    it('reads the option’s current revision first, then PUTs the value, autoload, and that revision as a precondition (#234)', async () => {
      const {cmd} = makeCmd()
      const get = vi.fn().mockResolvedValueOnce({autoload: 'no', name: 'wpseo_titles', revision: 'rev-1', value: {titleSep: '_'}})
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}
      const task = {output: ''}

      await cmd.pushOption({autoload: 'no', name: 'wpseo_titles', value: {titleSep: '-'}}, task)

      expect(get).toHaveBeenCalledWith('loopress/v1/options/wpseo_titles')
      expect(put).toHaveBeenCalledWith('loopress/v1/options/wpseo_titles', {
        autoload: 'no',
        expectedRevision: 'rev-1',
        value: {titleSep: '-'},
      })
      expect(task.output).toBe('Pushed: wpseo_titles')
    })

    it('omits expectedRevision for an option that does not exist remotely yet (a first push)', async () => {
      const {cmd} = makeCmd()
      const get = vi.fn().mockRejectedValueOnce(notFoundError())
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}
      const task = {output: ''}

      await cmd.pushOption({autoload: 'yes', name: 'brand_new_option', value: 'first value'}, task)

      expect(put).toHaveBeenCalledWith('loopress/v1/options/brand_new_option', {autoload: 'yes', value: 'first value'})
      expect(task.output).toBe('Pushed: brand_new_option')
    })

    it('sends the declared refs so WordPress turns the paths back into IDs', async () => {
      const {cmd} = makeCmd()
      const get = vi.fn().mockRejectedValueOnce(notFoundError())
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}
      const refs = {purchase_page: 'page'}

      await cmd.pushOption({autoload: 'yes', name: 'edd_settings', refs, value: {purchase_page: 'checkout'}})

      expect(put).toHaveBeenCalledWith('loopress/v1/options/edd_settings', {autoload: 'yes', refs, value: {purchase_page: 'checkout'}})
    })

    it('reads the option with its refs to compare it, and without them under --overwrite, which compares nothing', async () => {
      const refs = {purchase_page: 'page'}
      const {cmd} = makeCmd()
      const get = vi.fn().mockRejectedValue(notFoundError())
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put: vi.fn().mockResolvedValue({})}

      await cmd.pushOption({autoload: 'yes', name: 'edd_settings', refs, value: {purchase_page: 'checkout'}})
      cmd.overwrite = true
      await cmd.pushOption({autoload: 'yes', name: 'edd_settings', refs, value: {purchase_page: 'checkout'}})

      expect(get).toHaveBeenNthCalledWith(1, `loopress/v1/options/edd_settings?refs=${encodeURIComponent(JSON.stringify(refs))}`)
      expect(get).toHaveBeenNthCalledWith(2, 'loopress/v1/options/edd_settings')
    })

    it('does nothing in dry-run mode, not even reading the current revision', async () => {
      const {cmd} = makeCmd()
      cmd.dryRun = true
      const get = vi.fn()
      const put = vi.fn()
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}
      const task = {output: ''}

      await cmd.pushOption({autoload: 'yes', name: 'blogname', value: 'Hello'}, task)

      expect(get).not.toHaveBeenCalled()
      expect(put).not.toHaveBeenCalled()
      expect(task.output).toContain('[dry-run]')
    })

    it('records the failure and rethrows so Listr marks the task failed when the write is refused as stale (412)', async () => {
      const {cmd} = makeCmd()
      const get = vi.fn().mockResolvedValueOnce({autoload: 'yes', name: 'blogname', revision: 'rev-1', value: 'Hello'})
      const put = vi
        .fn()
        .mockRejectedValueOnce(new Error('Request failed (412) on .../options/blogname: "blogname" changed on WordPress since it was last read.'))
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}
      const task = {output: ''}

      await expect(cmd.pushOption({autoload: 'yes', name: 'blogname', value: 'Hello'}, task)).rejects.toThrow('412')

      expect(task.output).toContain('Failed to push')
      expect(cmd.failedCount).toBe(1)
    })

    it('records the failure and rethrows when reading the current revision itself fails (not a 404)', async () => {
      const {cmd} = makeCmd()
      const get = vi.fn().mockRejectedValueOnce(new Error('server error', {cause: {response: {statusCode: 500}}}))
      const put = vi.fn()
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}
      const task = {output: ''}

      await expect(cmd.pushOption({autoload: 'yes', name: 'blogname', value: 'Hello'}, task)).rejects.toThrow('server error')

      expect(put).not.toHaveBeenCalled()
      expect(task.output).toContain('Failed to push')
      expect(cmd.failedCount).toBe(1)
    })

    // A wp-admin edit landing after the push read the site, before this option's own revision
    // read: that read alone would take the edit in and overwrite it, and no snapshot holds it.
    it('refuses to write an option that changed on the site since the push read it', async () => {
      const {cmd} = makeCmd()
      cmd.siteConfig = makeEnv('local', 'http://localhost:8080')
      cmd.beforeState = new Map([['blogname', {autoload: 'on', value: 'Before'}]])
      const get = vi.fn().mockResolvedValueOnce({autoload: 'on', name: 'blogname', revision: 'rev-2', value: 'Edited in wp-admin'})
      const put = vi.fn()
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}
      const task = {output: ''}

      await expect(cmd.pushOption({autoload: 'on', name: 'blogname', value: 'Mine'}, task)).rejects.toThrow('"blogname" changed on')

      expect(put).not.toHaveBeenCalled()
      expect(cmd.failedCount).toBe(1)
    })

    it('refuses to write over an option created on the site since the push read it', async () => {
      const {cmd} = makeCmd()
      cmd.siteConfig = makeEnv('local', 'http://localhost:8080')
      cmd.beforeState = new Map()
      const get = vi.fn().mockResolvedValueOnce({autoload: 'on', name: 'brand_new', revision: 'rev-1', value: 'theirs'})
      const put = vi.fn()
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}

      await expect(cmd.pushOption({autoload: 'on', name: 'brand_new', value: 'mine'}, {output: ''})).rejects.toThrow('while this push ran')

      expect(put).not.toHaveBeenCalled()
    })

    it('writes an option still as the push read it, with its revision as the precondition', async () => {
      const {cmd} = makeCmd()
      cmd.beforeState = new Map([['blogname', {autoload: 'on', value: 'Before'}]])
      const get = vi.fn().mockResolvedValueOnce({autoload: 'on', name: 'blogname', revision: 'rev-1', value: 'Before'})
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}

      await cmd.pushOption({autoload: 'on', name: 'blogname', value: 'Mine'})

      expect(put).toHaveBeenCalledWith('loopress/v1/options/blogname', {autoload: 'on', expectedRevision: 'rev-1', value: 'Mine'})
    })

    it('writes over a change made during the push with --overwrite, like the outside-change check', async () => {
      const {cmd} = makeCmd()
      cmd.overwrite = true
      cmd.beforeState = new Map([['blogname', {autoload: 'on', value: 'Before'}]])
      const get = vi.fn().mockResolvedValueOnce({autoload: 'on', name: 'blogname', revision: 'rev-2', value: 'Edited in wp-admin'})
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn().mockResolvedValue({}), put}

      await cmd.pushOption({autoload: 'on', name: 'blogname', value: 'Mine'})

      expect(put).toHaveBeenCalledWith('loopress/v1/options/blogname', {autoload: 'on', expectedRevision: 'rev-2', value: 'Mine'})
    })
  })

  describe('run', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-option-push-test-'))
      mkdirSync(join(dir, 'options'), {recursive: true})
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
    })

    class TestPush extends Push {
      protected override async guardProductionPush(): Promise<void> {}
      protected override async recordDeployment(): Promise<void> {}

      setup(config: LoopressLocalConfig, siteConfig: EnvironmentConfig) {
        this.localConfig = config
        this.siteConfig = siteConfig
        this.dryRun = false
      }
    }

    function makeRunCmd() {
      const cmd = new TestPush([], fakeOclifConfig)
      cmd.setup({rootDir: dir}, makeEnv('production', 'https://acme.com'))
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockRejectedValue(notFoundError())
      const put = vi.fn().mockResolvedValue({})
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, post: vi.fn().mockResolvedValue({}), put}
      return {cmd, logs, put}
    }

    function writeOption(option: Record<string, unknown>): void {
      writeFileSync(join(dir, 'options', `${String(option.name)}.json`), JSON.stringify(option))
    }

    it('pushes every writable option, skips readonly ones, and returns both lists', async () => {
      writeOption({autoload: 'yes', name: 'blogname', value: 'Hello'})
      writeOption({autoload: 'no', name: 'siteurl', readonly: true, value: 'https://acme.com'})
      writeOption({autoload: 'no', name: 'home', readonly: true, value: 'https://acme.com'})
      const {cmd, logs, put} = makeRunCmd()

      const result = await cmd.run()

      expect(result).toEqual({pushed: ['blogname'], skipped: ['home', 'siteurl'], status: 'success'})
      expect(put).toHaveBeenCalledTimes(1)
      expect(put).toHaveBeenCalledWith('loopress/v1/options/blogname', {autoload: 'yes', value: 'Hello'})
      expect(logs.log).toHaveBeenCalledWith('Pushing tracked options to https://acme.com')
      expect(logs.log).toHaveBeenCalledWith(`Options path: ${join(dir, 'options')}`)
      expect(logs.log).toHaveBeenCalledWith('Skipping 2 readonly options: home, siteurl')
      expect(logs.log).toHaveBeenCalledWith('Found 1 option to push')
      expect(logs.log).toHaveBeenCalledWith('All options pushed.')
    })

    it('does not log a "Skipping" line when no option is readonly', async () => {
      writeOption({autoload: 'yes', name: 'blogname', value: 'Hello'})
      const {cmd, logs} = makeRunCmd()

      await cmd.run()

      expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Skipping'))
    })

    it('warns once about an unparseable file, pushes the rest, then fails the run', async () => {
      writeOption({autoload: 'yes', name: 'blogname', value: 'Hello'})
      writeFileSync(join(dir, 'options', 'broken.json'), JSON.stringify({autoload: 'yes', value: 1}))
      const {cmd, logs, put} = makeRunCmd()

      await expect(cmd.run()).rejects.toThrow(/1 file left out because they could not be read: .*broken\.json/u)

      expect(put).toHaveBeenCalledTimes(1)
      const skipWarnings = logs.warn.mock.calls.filter(([message]) => String(message).includes('broken.json'))
      expect(skipWarnings).toHaveLength(1)
    })

    it('reports a dry-run status and does not report success on a dry run', async () => {
      writeOption({autoload: 'yes', name: 'blogname', value: 'Hello'})
      const {cmd, logs, put} = makeRunCmd()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true

      const result = await cmd.run()

      expect(result).toEqual({changes: [{id: 'blogname', status: 'created'}], pushed: ['blogname'], skipped: [], status: 'dry-run'})
      expect(put).not.toHaveBeenCalled()
      expect(logs.log).not.toHaveBeenCalledWith('All options pushed.')
    })

    it('writes two files naming one option whatever refs each declares, when nobody edited the site', async () => {
      const refs = {purchase_page: 'page'}
      writeFileSync(join(dir, 'options', 'a.json'), JSON.stringify({autoload: 'yes', name: 'edd_settings', refs, value: {purchase_page: 'checkout'}}))
      writeFileSync(join(dir, 'options', 'b.json'), JSON.stringify({autoload: 'yes', name: 'edd_settings', value: {purchase_page: 7}}))
      const {cmd, put} = makeRunCmd()
      const get = vi.fn(async (endpoint: string) => ({autoload: 'yes', name: 'edd_settings', value: {purchase_page: endpoint.includes('refs=') ? 'cart' : 3}}))
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = get

      await cmd.run()

      expect(put).toHaveBeenCalledTimes(2)
    })

    it('errors with the failed count instead of reporting success', async () => {
      writeOption({autoload: 'yes', name: 'blogname', value: 'Hello'})
      writeOption({autoload: 'yes', name: 'blogdescription', value: 'Tagline'})
      const {cmd, logs, put} = makeRunCmd()
      put.mockRejectedValueOnce(new Error('boom'))

      await expect(cmd.run()).rejects.toThrow('1 option failed to push.')
      expect(logs.log).not.toHaveBeenCalledWith('All options pushed.')
    })
  })
})
