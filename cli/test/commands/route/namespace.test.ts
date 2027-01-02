import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import Pull from '../../../src/commands/route/pull.js'
import Push from '../../../src/commands/route/push.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

const {writeLocalConfig} = vi.hoisted(() => ({writeLocalConfig: vi.fn()}))
vi.mock('../../../src/adapters/files/loopress-config.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  writeLocalConfig,
}))

type PushCommand = InstanceType<typeof Push>
type PullCommand = InstanceType<typeof Pull>

type Wp = {get: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>}
type Namespaced = {dryRun: boolean; localConfig: Record<string, unknown>; siteConfig: unknown; wpClient: Wp}

function setup(cmd: PullCommand | PushCommand, remote: string, localConfig: Record<string, unknown> = {}, dryRun = false) {
  const wp: Wp = {get: vi.fn(async () => ({namespace: remote})), put: vi.fn(async () => ({}))}
  Object.assign(cmd as unknown as Namespaced, {dryRun, localConfig, siteConfig: makeEnv('staging', 'https://staging.acme.com'), wpClient: wp})
  const {log} = silenceLogs(cmd)
  return {log, wp}
}

describe('route namespace', () => {
  beforeEach(() => writeLocalConfig.mockReset())

  describe('push', () => {
    const run = async (cmd: PushCommand) => (cmd as unknown as {pushNamespace(): Promise<string | undefined>}).pushNamespace()

    it('sends the configured namespace when the site differs', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const {wp} = setup(cmd, 'loopress-api/v1', {route: {namespace: 'my-api/v2'}})
      await run(cmd)
      expect(wp.put).toHaveBeenCalledWith('loopress/v1/api-namespace', {namespace: 'my-api/v2'})
    })

    it('returns the previous namespace so a failed batch can restore it', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const {wp} = setup(cmd, 'old-api/v1', {route: {namespace: 'my-api/v2'}})
      expect(await run(cmd)).toBe('old-api/v1')

      await (cmd as unknown as {restoreNamespace(previous: string): Promise<void>}).restoreNamespace('old-api/v1')
      expect(wp.put).toHaveBeenLastCalledWith('loopress/v1/api-namespace', {namespace: 'old-api/v1', restore: true})
    })

    it('puts the previous namespace back when the site refuses the routes', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lps-namespace-'))
      try {
        writeFileSync(join(root, 'hello.php'), "<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello\n{\n}\n")
        const cmd = new Push([root], fakeOclifConfig)
        const {wp} = setup(cmd, 'old-api/v1', {rootDir: root, route: {namespace: 'my-api/v2'}})
        wp.get = vi.fn(async (path: string) => (path === 'loopress/v1/api-namespace' ? {namespace: 'old-api/v1'} : []))
        const post = vi.fn().mockRejectedValue(new Error('boom', {cause: {response: {statusCode: 400}}}))
        Object.assign(wp, {post})
        Object.assign(cmd, {overwrite: true})

        await expect(cmd.run()).rejects.toThrow('boom')

        expect(post).toHaveBeenCalledWith('loopress/v1/api-files/batch', expect.anything())
        expect(wp.put.mock.calls).toEqual([
          ['loopress/v1/api-namespace', {namespace: 'my-api/v2'}],
          ['loopress/v1/api-namespace', {namespace: 'old-api/v1', restore: true}],
        ])
      } finally {
        rmSync(root, {force: true, recursive: true})
      }
    })

    it('sends nothing when the site already uses it', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const {wp} = setup(cmd, 'my-api/v2', {route: {namespace: 'my-api/v2'}})
      await run(cmd)
      expect(wp.put).not.toHaveBeenCalled()
    })

    it('tells the site which files the same push prunes', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const {wp} = setup(cmd, 'old-api/v1', {route: {namespace: 'my-api/v2'}})
      await (cmd as unknown as {pushNamespace(pruneList: string[]): Promise<string | undefined>}).pushNamespace(['search'])
      expect(wp.put).toHaveBeenCalledWith('loopress/v1/api-namespace', {namespace: 'my-api/v2', prune: ['search']})
    })

    it('still reads the old api.namespace key', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const {wp} = setup(cmd, 'loopress-api/v1', {api: {namespace: 'my-api/v2'}})
      await run(cmd)
      expect(wp.put).toHaveBeenCalledWith('loopress/v1/api-namespace', {namespace: 'my-api/v2'})
    })

    it('uses the default namespace when none is configured', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const {wp} = setup(cmd, 'old-api/v1')
      await run(cmd)
      expect(wp.put).toHaveBeenCalledWith('loopress/v1/api-namespace', {namespace: 'loopress-api/v1'})
    })

    it.each([
      ['my-api/v2', true],
      ['loopress-api/v1', undefined],
    ])('flags a dry run from %s that would change the namespace, even with unchanged files', async (remote, rewrites) => {
      const root = mkdtempSync(join(tmpdir(), 'lps-namespace-'))
      try {
        writeFileSync(join(root, 'hello.php'), "<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello\n{\n}\n")
        const cmd = new Push([root, '--dry-run'], fakeOclifConfig)
        const {wp} = setup(cmd, 'my-api/v2', {rootDir: root, route: {namespace: remote === 'my-api/v2' ? 'new-api/v1' : remote}}, true)
        wp.get = vi.fn(async (path: string) => (path === 'loopress/v1/api-namespace' ? {namespace: remote} : []))

        const result = await cmd.run()

        expect(result.rewrites).toBe(rewrites)
        expect(wp.put).not.toHaveBeenCalled()
      } finally {
        rmSync(root, {force: true, recursive: true})
      }
    })

    it('only reports the change on a dry run', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const {log, wp} = setup(cmd, 'loopress-api/v1', {route: {namespace: 'my-api/v2'}}, true)
      await run(cmd)
      expect(wp.put).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Would change the API namespace'))
    })

    it.each(['loopress/v1', 'Bad Name', null])('refuses the invalid namespace %j before any request', async (namespace) => {
      const cmd = new Push([], fakeOclifConfig)
      const {wp} = setup(cmd, 'loopress-api/v1', {route: {namespace}})
      await expect(cmd.run()).rejects.toThrow(/route\.namespace/u)
      expect(wp.get).not.toHaveBeenCalled()
      expect(wp.put).not.toHaveBeenCalled()
    })
  })

  describe('pull', () => {
    const run = async (cmd: PullCommand) => (cmd as unknown as {pullNamespace(): Promise<void>}).pullNamespace()

    it("writes the site's namespace into loopress.json", async () => {
      const cmd = new Pull([], fakeOclifConfig)
      setup(cmd, 'my-api/v2', {rootDir: 'wp'})
      await run(cmd)
      expect(writeLocalConfig).toHaveBeenCalledWith({rootDir: 'wp', route: {namespace: 'my-api/v2'}})
    })

    it('leaves loopress.json alone when it already matches', async () => {
      const cmd = new Pull([], fakeOclifConfig)
      setup(cmd, 'loopress-api/v1')
      await run(cmd)
      expect(writeLocalConfig).not.toHaveBeenCalled()
    })

    it('does not write on a dry run', async () => {
      const cmd = new Pull([], fakeOclifConfig)
      setup(cmd, 'my-api/v2', {}, true)
      await run(cmd)
      expect(writeLocalConfig).not.toHaveBeenCalled()
    })
  })
})
