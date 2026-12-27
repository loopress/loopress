import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Push from '../../../src/commands/acf/push.js'
import {acfEndpoint} from '../../../src/resources/acf/format.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {notFoundError} from '../../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {readJson} from '../../helpers/read-json.js'

// loadObjects() and pushObject() are private; the cast below is the same escape hatch used
// throughout this CLI's test suite to unit-test command internals without going through the
// full oclif run() lifecycle (see snippet push.test.ts).
type PushWithLoadObjects = {loadObjects(dir: string): Promise<Array<Record<string, unknown>>>}
type PushWithPushObject = {
  failedCount: number
  pushObject(type: string, object: Record<string, unknown>, task?: {output: string}): Promise<void>
  wpClient: {get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>}
}

// Mirrors WpClient.isNotFoundError()'s expected shape (see adapters/wordpress/wp-client.ts).
async function loadObjects(dir: string): Promise<Array<Record<string, unknown>>> {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  return (cmd as unknown as PushWithLoadObjects).loadObjects(dir)
}

describe('acf push', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-acf-push-test-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('loadObjects', () => {
    it('loads every .json file in the directory', async () => {
      writeFileSync(join(dir, 'group_1.json'), JSON.stringify({key: 'group_1', title: 'One'}))
      writeFileSync(join(dir, 'group_2.json'), JSON.stringify({key: 'group_2', title: 'Two'}))

      const objects = await loadObjects(dir)

      expect(objects).toHaveLength(2)
    })

    it('leaves the file on disk untouched (no rename, unlike snippet push)', async () => {
      writeFileSync(join(dir, 'post_type_1.json'), JSON.stringify({key: 'post_type_1', title: 'Original'}))

      await loadObjects(dir)

      expect(existsSync(join(dir, 'post_type_1.json'))).toBe(true)
      expect(readJson(dir, 'post_type_1.json')).toMatchObject({title: 'Original'})
    })

    it('ignores non-.json files', async () => {
      writeFileSync(join(dir, 'README.md'), '# notes')

      const objects = await loadObjects(dir)

      expect(objects).toEqual([])
    })

    it('returns an empty list when the directory does not exist yet', async () => {
      const objects = await loadObjects(join(dir, 'does-not-exist'))

      expect(objects).toEqual([])
    })

    it('skips a file with malformed JSON instead of aborting the rest', async () => {
      writeFileSync(join(dir, 'broken.json'), '{ this is not valid json !!')
      writeFileSync(join(dir, 'fine.json'), JSON.stringify({key: 'group_1', title: 'Fine'}))

      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)

      const objects = await (cmd as unknown as PushWithLoadObjects).loadObjects(dir)

      expect(objects).toHaveLength(1)
      expect(objects[0]?.title).toBe('Fine')
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('broken.json'))
    })

    it('skips a file whose JSON is missing a "key" instead of aborting the rest', async () => {
      writeFileSync(join(dir, 'no-key.json'), JSON.stringify({title: 'No key'}))
      writeFileSync(join(dir, 'fine.json'), JSON.stringify({key: 'group_1', title: 'Fine'}))

      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)

      const objects = await (cmd as unknown as PushWithLoadObjects).loadObjects(dir)

      expect(objects).toHaveLength(1)
      expect(objects[0]?.title).toBe('Fine')
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('no-key.json'))
    })
  })

  describe('pushObject', () => {
    const object = {key: 'group_1', title: 'Demo'}

    it('routes the failure message through task.output instead of warn, and rethrows so Listr marks the task failed', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockRejectedValueOnce(notFoundError())
      const post = vi.fn().mockRejectedValueOnce(new Error('boom'))
      ;(cmd as unknown as PushWithPushObject).wpClient = {get, post}
      const task = {output: ''}

      await expect((cmd as unknown as PushWithPushObject).pushObject('field-groups', object, task)).rejects.toThrow('boom')

      expect(task.output).toBe('Failed to push group_1: boom')
      expect(logs.warn).not.toHaveBeenCalled()
      expect((cmd as unknown as PushWithPushObject).failedCount).toBe(1)
    })

    it('falls back to warn when called without a task', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockRejectedValueOnce(notFoundError())
      const post = vi.fn().mockRejectedValueOnce(new Error('boom'))
      ;(cmd as unknown as PushWithPushObject).wpClient = {get, post}

      await expect((cmd as unknown as PushWithPushObject).pushObject('field-groups', object)).rejects.toThrow('boom')

      expect(logs.warn).toHaveBeenCalledWith('  Failed to push group_1: boom')
      expect((cmd as unknown as PushWithPushObject).failedCount).toBe(1)
    })

    it('posts to the endpoint for the given type with the object as the body when it does not exist remotely yet (a first push)', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockRejectedValueOnce(notFoundError())
      const post = vi.fn().mockResolvedValueOnce(object)
      ;(cmd as unknown as PushWithPushObject).wpClient = {get, post}
      const task = {output: ''}

      await (cmd as unknown as PushWithPushObject).pushObject('post-types', object, task)

      expect(get).toHaveBeenCalledWith('loopress/v1/acf/post-types/group_1')
      expect(post).toHaveBeenCalledWith('loopress/v1/acf/post-types', object)
      expect(task.output).toBe('Pushed: group_1')
    })

    it('reads the object’s current revision first, then posts the object with that revision as a precondition (#234)', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({key: 'group_1', revision: 'rev-1', title: 'Old'})
      const post = vi.fn().mockResolvedValueOnce(object)
      ;(cmd as unknown as PushWithPushObject).wpClient = {get, post}
      const task = {output: ''}

      await (cmd as unknown as PushWithPushObject).pushObject('field-groups', object, task)

      expect(get).toHaveBeenCalledWith('loopress/v1/acf/field-groups/group_1')
      expect(post).toHaveBeenCalledWith('loopress/v1/acf/field-groups', {...object, expectedRevision: 'rev-1'})
      expect(task.output).toBe('Pushed: group_1')
    })

    it('records the failure and rethrows so Listr marks the task failed when the write is refused as stale (412)', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({key: 'group_1', revision: 'rev-1', title: 'Old'})
      const post = vi
        .fn()
        .mockRejectedValueOnce(new Error('Request failed (412) on .../acf/field-groups: "group_1" changed on WordPress since it was last read.'))
      ;(cmd as unknown as PushWithPushObject).wpClient = {get, post}
      const task = {output: ''}

      await expect((cmd as unknown as PushWithPushObject).pushObject('field-groups', object, task)).rejects.toThrow('412')

      expect(logs.warn).not.toHaveBeenCalled()
      expect(task.output).toContain('Failed to push')
      expect((cmd as unknown as PushWithPushObject).failedCount).toBe(1)
    })

    it('records the failure and rethrows when reading the current revision itself fails (not a 404)', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockRejectedValueOnce(new Error('server error', {cause: {response: {statusCode: 500}}}))
      const post = vi.fn()
      ;(cmd as unknown as PushWithPushObject).wpClient = {get, post}
      const task = {output: ''}

      await expect((cmd as unknown as PushWithPushObject).pushObject('field-groups', object, task)).rejects.toThrow('server error')

      expect(post).not.toHaveBeenCalled()
      expect(logs.warn).not.toHaveBeenCalled()
      expect(task.output).toContain('Failed to push')
      expect((cmd as unknown as PushWithPushObject).failedCount).toBe(1)
    })
  })

  describe('run', () => {
    class TestPush extends Push {
      protected override async guardProductionPush(): Promise<void> {}
      protected override async recordDeployment(): Promise<void> {}

      setup(config: LoopressLocalConfig, siteConfig: EnvironmentConfig) {
        this.localConfig = config
        this.siteConfig = siteConfig
        this.dryRun = false
      }
    }

    function makeRunCmd(argv: string[] = []) {
      const cmd = new TestPush(argv, fakeOclifConfig)
      cmd.setup({rootDir: dir}, makeEnv('production', 'https://acme.com'))
      const logs = silenceLogs(cmd)
      // The site is empty: listing a type (the remote read before the push) gives nothing, looking
      // up one object is a 404.
      const get = vi.fn(async (path: string): Promise<unknown> => {
        if (/\/(?:field-groups|post-types|taxonomies|options-pages|ui-options-pages)\/?$/u.test(path)) return []
        throw notFoundError()
      })
      // Writes resolve to `{}`; ACF's normalize route, read-only, echoes the objects back.
      const post = vi.fn(async (path: string, body: {key?: string; objects?: unknown[]; title?: string}): Promise<unknown> => (path.startsWith('loopress/v1/acf/normalize/') ? body.objects : {}))
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, post}
      return {cmd, get, logs, post}
    }

    // The writes to ACF's routes, not the rollback snapshot sent after them nor the read-only
    // normalize calls of the comparison before them.
    function pushes(post: ReturnType<typeof vi.fn>): unknown[][] {
      return post.mock.calls.filter(([path]: unknown[]) => path !== 'loopress/v1/snapshots' && !String(path).startsWith('loopress/v1/acf/normalize/'))
    }

    function writeObject(type: string, key: string): void {
      mkdirSync(join(dir, 'acf', type), {recursive: true})
      writeFileSync(join(dir, 'acf', type, `${key}.json`), JSON.stringify({key, title: key}))
    }

    it('pushes every object of every type to its own endpoint, then reports success', async () => {
      writeObject('field-groups', 'group_1')
      writeObject('taxonomies', 'taxonomy_1')
      const {cmd, logs, post} = makeRunCmd()

      await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/acf/field-groups', {key: 'group_1', title: 'group_1'})
      expect(post).toHaveBeenCalledWith('loopress/v1/acf/taxonomies', {key: 'taxonomy_1', title: 'taxonomy_1'})
      expect(pushes(post)).toHaveLength(2)
      expect(logs.log).toHaveBeenCalledWith('Pushing ACF configuration to https://acme.com')
      expect(logs.log).toHaveBeenCalledWith(`ACF path: ${join(dir, 'acf')}`)
      expect(logs.log).toHaveBeenCalledWith('Found 1 field-groups to push')
      expect(logs.log).toHaveBeenCalledWith('All ACF objects pushed.')
    })

    it('limits the push to the types passed with --type', async () => {
      writeObject('field-groups', 'group_1')
      writeObject('taxonomies', 'taxonomy_1')
      const {cmd, post} = makeRunCmd(['--type', 'taxonomies'])

      await cmd.run()

      expect(pushes(post)).toHaveLength(1)
      expect(post).toHaveBeenCalledWith('loopress/v1/acf/taxonomies', {key: 'taxonomy_1', title: 'taxonomy_1'})
    })

    it('does not log a "Found" line for a type with no local objects', async () => {
      writeObject('field-groups', 'group_1')
      const {cmd, logs} = makeRunCmd()

      await cmd.run()

      expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('taxonomies to push'))
    })

    it('neither writes nor reports success on a dry run', async () => {
      writeObject('field-groups', 'group_1')
      const {cmd, get, logs, post} = makeRunCmd()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      get.mockResolvedValue([])

      await cmd.run()

      expect(post).not.toHaveBeenCalledWith(acfEndpoint('field-groups'), expect.anything())
      expect(logs.log).not.toHaveBeenCalledWith('All ACF objects pushed.')
    })

    it('names each object a dry run would create, change or leave, and the fields of a changed group', async () => {
      mkdirSync(join(dir, 'acf', 'field-groups'), {recursive: true})
      const field = (key: string, name: string, label = name) => ({key, label, name, type: 'text'})
      const group = {fields: [field('f1', 'price', 'Price'), field('f3', 'sku')], key: 'group_product', title: 'Product'}
      writeFileSync(join(dir, 'acf', 'field-groups', 'group_product.json'), JSON.stringify(group))
      writeObject('field-groups', 'group_same')
      writeObject('taxonomies', 'taxonomy_new')
      const {cmd, get} = makeRunCmd()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      get.mockImplementation(async (endpoint: string) =>
        endpoint === 'loopress/v1/acf/field-groups'
          ? [
              {...group, fields: [field('f1', 'price', 'Old price'), field('f2', 'weight')], modified: 1},
              {key: 'group_same', modified: 2, title: 'group_same'},
            ]
          : [],
      )

      const result = await cmd.run()

      expect(result.changes).toEqual([
        {fields: {added: ['sku'], changed: ['price'], removed: ['weight']}, id: 'field-groups/group_product', site: expect.any(String), status: 'changed'},
        {id: 'field-groups/group_same', status: 'unchanged'},
        {id: 'taxonomies/taxonomy_new', status: 'created'},
      ])
    })

    // The local site without ACF: the dry run used to announce "pushed", the real push got a 409.
    it('fails the dry run the way the real push would when the site refuses the read', async () => {
      writeObject('field-groups', 'group_1')
      const {cmd, get, post} = makeRunCmd()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      get.mockRejectedValue(new Error('ACF is not active', {cause: {response: {statusCode: 409}}}))

      await expect(cmd.run()).rejects.toThrow('The site would refuse this push: ACF is not active')
      expect(post).not.toHaveBeenCalled()
    })

    describe('an object edited on the site while the push runs', () => {
      // A site holding two groups, whose second one is edited (or not) while it answers the write
      // of the first. As the real routes, only the single read carries a revision, and every save
      // stamps `modified`.
      function makeSite(argv: string[], edit?: (site: Map<string, Record<string, unknown>>) => void, afterFirstB?: (site: Map<string, Record<string, unknown>>) => void) {
        writeObject('field-groups', 'group_a')
        writeObject('field-groups', 'group_b')
        const {cmd, get, post} = makeRunCmd(argv)
        const site = new Map<string, Record<string, unknown>>(['group_a', 'group_b'].map((key) => [key, {key, modified: 1, title: 'before'}]))
        get.mockImplementation(async (path) => {
          if (path === 'loopress/v1/acf/field-groups') return site.values().toArray()
          const found = site.get(path.replace('loopress/v1/acf/field-groups/', ''))
          if (found) return {...found, modified: 2, revision: `rev-${String(found.title)}`}
          if (/\/(?:post-types|taxonomies|options-pages|ui-options-pages)$/u.test(path)) return []
          throw notFoundError()
        })
        post.mockImplementation(async (path, body) => {
          if (path.startsWith('loopress/v1/acf/normalize/')) return body.objects
          if (path !== 'loopress/v1/acf/field-groups') return {}
          const {key = '', title} = body
          site.set(key, {key, modified: 3, title})
          if (key === 'group_a') edit?.(site)
          if (title === 'group_b') afterFirstB?.(site)
          return {revision: `rev-${String(title)}`}
        })
        // Set by init() from the flag, which these tests do not run.
        ;(cmd as unknown as {overwrite: boolean}).overwrite = argv.includes('--overwrite')
        const titles = () => Object.fromEntries([...site].map(([key, {title}]) => [key, title]))
        return {cmd, titles}
      }

      const editSecond = (site: Map<string, Record<string, unknown>>) => { site.set('group_b', {key: 'group_b', modified: 4, title: 'edited in wp-admin'}) }

      it('is not written, the push fails and names it, the other one is written', async () => {
        const {cmd, titles} = makeSite([], editSecond)
        const error = vi.spyOn(cmd as unknown as {reportTaskFailure(message: string): void}, 'reportTaskFailure')

        await expect(cmd.run()).rejects.toThrow('1 ACF object failed to push.')

        expect(titles()).toEqual({group_a: 'group_a', group_b: 'edited in wp-admin'})
        expect(error.mock.calls[0]?.[0]).toContain('"group_b" changed on https://acme.com while this push ran')
      })

      it('is not created again when it was deleted', async () => {
        const {cmd, titles} = makeSite([], (site) => { site.delete('group_b') })

        await expect(cmd.run()).rejects.toThrow('1 ACF object failed to push.')

        expect(titles()).toEqual({group_a: 'group_a'})
      })

      it('is overwritten with --overwrite', async () => {
        const {cmd, titles} = makeSite(['--overwrite'], editSecond)

        await cmd.run()

        expect(titles()).toEqual({group_a: 'group_a', group_b: 'group_b'})
      })

      it('does not refuse a push nobody edited anything during', async () => {
        const {cmd, titles} = makeSite([])

        await cmd.run()

        expect(titles()).toEqual({group_a: 'group_a', group_b: 'group_b'})
      })

      it('does not take the write of another file with the same key for an edit', async () => {
        const {cmd, titles} = makeSite([])
        writeFileSync(join(dir, 'acf', 'field-groups', 'group_b_copy.json'), JSON.stringify({key: 'group_b', title: 'copy'}))

        await cmd.run()

        expect(titles()).toEqual({group_a: 'group_a', group_b: 'copy'})
      })

      it('keeps an edit made between the writes of two files with the same key', async () => {
        const {cmd, titles} = makeSite([], undefined, editSecond)
        writeFileSync(join(dir, 'acf', 'field-groups', 'group_b_copy.json'), JSON.stringify({key: 'group_b', title: 'copy'}))

        await expect(cmd.run()).rejects.toThrow('1 ACF object failed to push.')

        expect(titles()).toEqual({group_a: 'group_a', group_b: 'edited in wp-admin'})
      })
    })

    it('errors with the total failed count when some pushes fail, instead of reporting success', async () => {
      writeObject('field-groups', 'group_1')
      writeObject('post-types', 'post_type_1')
      const {cmd, logs, post} = makeRunCmd()
      post.mockRejectedValue(new Error('boom'))

      await expect(cmd.run()).rejects.toThrow('2 ACF objects failed to push.')
      expect(logs.log).not.toHaveBeenCalledWith('All ACF objects pushed.')
    })
  })
})
