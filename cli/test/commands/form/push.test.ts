import type * as FsPromises from 'node:fs/promises'

import {existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {rename} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Push from '../../../src/commands/form/push.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {notFoundError} from '../../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {readJson} from '../../helpers/read-json.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {...actual, rename: vi.fn(actual.rename)}
})

// loadFiles(), ensureCanonicalFilename() and pushForm() are private; the cast below is the
// same escape hatch used throughout this suite (see page/push.test.ts, snippet/push.test.ts)
// to unit-test command internals without going through the full oclif run() lifecycle.
type PushWithEnsureCanonicalFilename = {ensureCanonicalFilename(filePath: string, id: number, title: string): Promise<void>}
type PushWithLoadFiles = {loadFiles(dir: string): Promise<Array<{data: Record<string, unknown>; filePath: string}>>}
type PushWithPushForm = {
  beforeState: Map<string, unknown> | undefined
  failedCount: number
  overwrite: boolean
  pushForm(filePath: string, data: Record<string, unknown>, task?: {output: string}): Promise<void>
  siteConfig: EnvironmentConfig
  wpClient: {get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>}
}

async function ensureCanonicalFilename(filePath: string, id: number, title: string): Promise<void> {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  return (cmd as unknown as PushWithEnsureCanonicalFilename).ensureCanonicalFilename(filePath, id, title)
}

async function loadFiles(dir: string): Promise<Array<{data: Record<string, unknown>; filePath: string}>> {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  return (cmd as unknown as PushWithLoadFiles).loadFiles(dir)
}

// Mirrors WpClient.isNotFoundError()'s expected shape (see adapters/wordpress/wp-client.ts).
describe('form push', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-form-push-test-'))
    vi.mocked(rename).mockClear()
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('loadFiles', () => {
    it('reads a well-formed .json file', async () => {
       
      writeFileSync(join(dir, '9-contact.json'), JSON.stringify({id: 9, settings: {form_title: 'Contact'}}))

      const forms = await loadFiles(dir)

       
      expect(forms).toEqual([{data: {id: 9, settings: {form_title: 'Contact'}}, filePath: join(dir, '9-contact.json')}])
    })

    it('skips a file with malformed JSON instead of aborting the rest', async () => {
      writeFileSync(join(dir, '1-broken.json'), '{ this is not valid json !!')
      writeFileSync(join(dir, '2-fine.json'), JSON.stringify({id: 2}))

      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)

      const forms = await (cmd as unknown as PushWithLoadFiles).loadFiles(dir)

      expect(forms).toHaveLength(1)
      expect(forms[0]?.data).toEqual({id: 2})
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('1-broken.json'))
    })

    it('skips a file that parses to valid JSON but not an object (e.g. a bare number)', async () => {
      writeFileSync(join(dir, '1-number.json'), '42')
      writeFileSync(join(dir, '2-fine.json'), JSON.stringify({id: 2}))

      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)

      const forms = await (cmd as unknown as PushWithLoadFiles).loadFiles(dir)

      expect(forms).toHaveLength(1)
      expect(forms[0]?.data).toEqual({id: 2})
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('not a JSON object'))
    })

    // typeof null === 'object' in JS, so a literal JSON `null` file only trips the explicit
    // `=== null` half of the guard, not the `typeof !== 'object'` half covered by the number
    // case above; both halves need their own case to be sure neither one is a no-op.
    it('skips a file that parses to a literal JSON null', async () => {
      writeFileSync(join(dir, '1-null.json'), 'null')

      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)

      const forms = await (cmd as unknown as PushWithLoadFiles).loadFiles(dir)

      expect(forms).toHaveLength(0)
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('not a JSON object'))
    })

    it('ignores non-.json files', async () => {
      writeFileSync(join(dir, '9-contact.json'), JSON.stringify({id: 9}))
      writeFileSync(join(dir, 'README.md'), '# notes')

      const forms = await loadFiles(dir)

      expect(forms).toHaveLength(1)
    })

    it('returns an empty array when the directory does not exist yet', async () => {
      const forms = await loadFiles(join(dir, 'does-not-exist'))

      expect(forms).toEqual([])
    })

    it('rethrows a readdir failure that is not ENOENT instead of silently returning no forms', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const eacces = Object.assign(new Error('EACCES'), {code: 'EACCES'})
      const readdirMock = vi.spyOn(await import('node:fs/promises'), 'readdir').mockRejectedValueOnce(eacces)

      await expect((cmd as unknown as PushWithLoadFiles).loadFiles(dir)).rejects.toThrow('EACCES')

      readdirMock.mockRestore()
    })
  })

  describe('ensureCanonicalFilename', () => {
    it('renames a file with no id/slug in its name to the canonical <id>-<slug>.json name', async () => {
      writeFileSync(join(dir, 'demo.json'), JSON.stringify({id: 8}))

      await ensureCanonicalFilename(join(dir, 'demo.json'), 8, 'demo')

      expect(readdirSync(dir).toSorted((a, b) => a.localeCompare(b))).toEqual(['8-demo.json'])
      expect(existsSync(join(dir, 'demo.json'))).toBe(false)
    })

    it('leaves an already-canonical file in place, without calling rename at all', async () => {
       
      writeFileSync(join(dir, '6-hello.json'), JSON.stringify({id: 6, settings: {form_title: 'hello'}}))

      await ensureCanonicalFilename(join(dir, '6-hello.json'), 6, 'hello')

      expect(readdirSync(dir).toSorted((a, b) => a.localeCompare(b))).toEqual(['6-hello.json'])
      expect(rename).not.toHaveBeenCalled()
    })

    it('slugifies a title with spaces and punctuation for the new filename', async () => {
      writeFileSync(join(dir, 'weird name.json'), JSON.stringify({id: 9}))

      await ensureCanonicalFilename(join(dir, 'weird name.json'), 9, 'Weird Name!')

      expect(readdirSync(dir).toSorted((a, b) => a.localeCompare(b))).toEqual(['9-weird-name.json'])
    })

    it('falls back to "untitled" for a title that slugifies to nothing', async () => {
      writeFileSync(join(dir, 'blank.json'), JSON.stringify({id: 4}))

      await ensureCanonicalFilename(join(dir, 'blank.json'), 4, '???')

      expect(readdirSync(dir).toSorted((a, b) => a.localeCompare(b))).toEqual(['4-untitled.json'])
    })
  })

  describe('pushForm', () => {
    it('routes the failure message through task.output instead of warn, and rethrows so Listr marks the task failed', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi.fn().mockRejectedValueOnce(new Error('boom'))
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await expect(

        (cmd as unknown as PushWithPushForm).pushForm(join(dir, 'demo.json'), {id: 8, settings: {form_title: 'Demo'}}, task),
      ).rejects.toThrow('boom')

      expect(task.output).toBe('Failed to push Demo: boom')
      expect(logs.warn).not.toHaveBeenCalled()
      expect((cmd as unknown as PushWithPushForm).failedCount).toBe(1)
    })

    it('falls back to warn when called without a task', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi.fn().mockRejectedValueOnce(new Error('boom'))
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post: vi.fn(), put}

      await expect((cmd as unknown as PushWithPushForm).pushForm(join(dir, 'demo.json'), {id: 8, settings: {form_title: 'Demo'}})).rejects.toThrow(
        'boom',
      )

      expect(logs.warn).toHaveBeenCalledWith('  Failed to push Demo: boom')
      expect((cmd as unknown as PushWithPushForm).failedCount).toBe(1)
    })

    it('reads the form’s current revision first, then PUTs the payload and that revision as a precondition (#234)', async () => {

      writeFileSync(join(dir, 'demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi.fn().mockResolvedValueOnce({})
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await (cmd as unknown as PushWithPushForm).pushForm(join(dir, 'demo.json'), {id: 8, settings: {form_title: 'Demo'}}, task)

      expect(get).toHaveBeenCalledWith('loopress/v1/forms/8')
      expect(put).toHaveBeenCalledWith('loopress/v1/forms/8', {expectedRevision: 'rev-1', id: 8, settings: {form_title: 'Demo'}})
      expect(task.output).toBe('Pushed: Demo')
      expect(readdirSync(dir).toSorted((a, b) => a.localeCompare(b))).toEqual(['8-demo.json'])
    })

    // A wp-admin edit landing after the push read the site, before this form's own revision read:
    // that read alone would take the edit in and overwrite it, and no snapshot holds it.
    it('refuses to write a form that changed on the site since the push read it', async () => {
      writeFileSync(join(dir, '8-demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig) as unknown as PushWithPushForm
      silenceLogs(cmd as unknown as Push)
      cmd.siteConfig = makeEnv('local', 'http://localhost:8080')
      cmd.beforeState = new Map([['8', {fields: [{label: 'Name'}], id: 8, settings: {form_title: 'Demo'}}]])
      const get = vi.fn().mockResolvedValueOnce({fields: [{label: 'Edited in wp-admin'}], id: 8, revision: 'rev-2', settings: {form_title: 'Demo'}})
      const put = vi.fn()
      cmd.wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await expect(cmd.pushForm(join(dir, '8-demo.json'), {id: 8, settings: {form_title: 'Demo'}}, task)).rejects.toThrow('form 8 changed on')

      expect(put).not.toHaveBeenCalled()
      expect(cmd.failedCount).toBe(1)
    })

    it('writes a form still as the push read it (its revision aside), with that revision as the precondition', async () => {
      writeFileSync(join(dir, '8-demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig) as unknown as PushWithPushForm
      silenceLogs(cmd as unknown as Push)
      cmd.beforeState = new Map([['8', {fields: [{label: 'Name'}], id: 8, settings: {form_title: 'Demo'}}]])
      const get = vi.fn().mockResolvedValueOnce({fields: [{label: 'Name'}], id: 8, revision: 'rev-1', settings: {form_title: 'Demo'}})
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn(), put}

      await cmd.pushForm(join(dir, '8-demo.json'), {id: 8, settings: {form_title: 'Demo'}})

      expect(put).toHaveBeenCalledWith('loopress/v1/forms/8', {expectedRevision: 'rev-1', id: 8, settings: {form_title: 'Demo'}})
    })

    it('writes a form the list read did not return, with its revision as the only precondition', async () => {
      writeFileSync(join(dir, '8-demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig) as unknown as PushWithPushForm
      silenceLogs(cmd as unknown as Push)
      cmd.beforeState = new Map()
      const get = vi.fn().mockResolvedValueOnce({fields: [], id: 8, revision: 'rev-1', settings: {form_title: 'Demo'}})
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn(), put}

      await cmd.pushForm(join(dir, '8-demo.json'), {id: 8, settings: {form_title: 'Demo'}})

      expect(put).toHaveBeenCalledWith('loopress/v1/forms/8', expect.objectContaining({expectedRevision: 'rev-1'}))
    })

    it('writes over a change made during the push with --overwrite, like the outside-change check', async () => {
      writeFileSync(join(dir, '8-demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig) as unknown as PushWithPushForm
      silenceLogs(cmd as unknown as Push)
      cmd.overwrite = true
      cmd.beforeState = new Map([['8', {fields: [{label: 'Name'}], id: 8, settings: {form_title: 'Demo'}}]])
      const get = vi.fn().mockResolvedValueOnce({fields: [{label: 'Edited in wp-admin'}], id: 8, revision: 'rev-2', settings: {form_title: 'Demo'}})
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn(), put}

      await cmd.pushForm(join(dir, '8-demo.json'), {id: 8, settings: {form_title: 'Demo'}})

      expect(put).toHaveBeenCalledWith('loopress/v1/forms/8', expect.objectContaining({expectedRevision: 'rev-2'}))
    })

    it('does not send allowNotifications by default, but adds it with --allow-notifications', async () => {
      const base = new Push([], fakeOclifConfig)
      silenceLogs(base)
      const get = vi.fn().mockResolvedValue({revision: 'rev-1'})
      const put = vi.fn().mockResolvedValue({})
      ;(base as unknown as PushWithPushForm).wpClient = {get, post: vi.fn(), put}
      // Already canonically named so ensureCanonicalFilename() is a no-op across both calls.
      const file = join(dir, '8-a.json')
      writeFileSync(file, '{}')

      await (base as unknown as PushWithPushForm).pushForm(file, {id: 8, settings: {form_title: 'A'}})
      expect(put).toHaveBeenLastCalledWith('loopress/v1/forms/8', {expectedRevision: 'rev-1', id: 8, settings: {form_title: 'A'}})

      ;(base as unknown as {allowNotifications: boolean}).allowNotifications = true
      await (base as unknown as PushWithPushForm).pushForm(file, {id: 8, settings: {form_title: 'A'}})
      expect(put).toHaveBeenLastCalledWith('loopress/v1/forms/8', {
        allowNotifications: true,
        expectedRevision: 'rev-1',
        id: 8,
        settings: {form_title: 'A'},
      })
    })

    it('POSTs a new form when there is no local id, and renames the local file to the id WordPress assigned', async () => {
       
      writeFileSync(join(dir, 'new.json'), JSON.stringify({settings: {form_title: 'New'}}))
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
       
      const post = vi.fn().mockResolvedValueOnce({id: 42, settings: {form_title: 'New'}})
      ;(cmd as unknown as PushWithPushForm).wpClient = {get: vi.fn(), post, put: vi.fn()}

      await (cmd as unknown as PushWithPushForm).pushForm(join(dir, 'new.json'), {settings: {form_title: 'New'}})

      expect(post).toHaveBeenCalledWith('loopress/v1/forms', {settings: {form_title: 'New'}})
      expect(readdirSync(dir).toSorted((a, b) => a.localeCompare(b))).toEqual(['42-new.json'])
      // Written into the file too, so the next push updates form 42 instead of creating another.
      expect(readJson(dir, '42-new.json')).toEqual({id: 42, settings: {form_title: 'New'}})
    })

    it('refuses a form the site would strip active content from, listing it, and pushes it with --overwrite', async () => {
      const data = {fields: {3: {code: '<style>.x{}</style><p>Hi</p>'}}, id: 9, settings: {form_title: 'Contact'}}
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockResolvedValue({id: 9, revision: 'r1', settings: {form_title: 'Contact'}})
      const put = vi.fn().mockResolvedValue({id: 9})
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post: vi.fn(), put}

      // A plan refusal: decided before any write, never sent.
      const refusal = (cmd as unknown as {refusal(file: {data: Record<string, unknown>; filePath: string}, remote: undefined): string | undefined}).refusal({data, filePath: join(dir, '9-contact.json')}, undefined)
      expect(refusal).toContain('fields.3.code: <style>.x{}</style>')
      expect(refusal).toContain('pass --overwrite to push without it')
      expect(put).not.toHaveBeenCalled()

      ;(cmd as unknown as {overwrite: boolean}).overwrite = true
      await (cmd as unknown as PushWithPushForm).pushForm(join(dir, '9-contact.json'), data)
      expect(put).toHaveBeenCalledWith('loopress/v1/forms/9', {...data, allowStripping: true, expectedRevision: 'r1'})
    })

    it('skips the network entirely on a dry run, not even reading the current revision', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      const get = vi.fn()
      const post = vi.fn()
      const put = vi.fn()
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post, put}
      const task = {output: ''}

      await (cmd as unknown as PushWithPushForm).pushForm(join(dir, 'new.json'), {settings: {form_title: 'New'}}, task)

      expect(get).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
      expect(put).not.toHaveBeenCalled()
      expect(task.output).toBe('[dry-run] Would push: New')
    })

    it('omits expectedRevision for a form whose id exists locally but not remotely yet (e.g. a fresh install)', async () => {

      writeFileSync(join(dir, '8-demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockRejectedValueOnce(notFoundError())
      const put = vi.fn().mockRejectedValueOnce(notFoundError())

      const post = vi.fn().mockResolvedValueOnce({id: 99, settings: {form_title: 'Demo'}})
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post, put}

      await (cmd as unknown as PushWithPushForm).pushForm(join(dir, '8-demo.json'), {id: 8, settings: {form_title: 'Demo'}})

      expect(put).toHaveBeenCalledWith('loopress/v1/forms/8', {id: 8, settings: {form_title: 'Demo'}})

      expect(post).toHaveBeenCalledWith('loopress/v1/forms', {id: 8, settings: {form_title: 'Demo'}})
      expect(readdirSync(dir).toSorted((a, b) => a.localeCompare(b))).toEqual(['99-demo.json'])
    })

    it('rethrows a PUT failure that is not a 404 instead of falling back to create', async () => {

      writeFileSync(join(dir, '8-demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi.fn().mockRejectedValueOnce(new Error('server error'))
      const post = vi.fn()
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post, put}

      await expect(

        (cmd as unknown as PushWithPushForm).pushForm(join(dir, '8-demo.json'), {id: 8, settings: {form_title: 'Demo'}}),
      ).rejects.toThrow('server error')

      expect(post).not.toHaveBeenCalled()
    })

    it('records the failure and rethrows so Listr marks the task failed when the write is refused as stale (412)', async () => {

      writeFileSync(join(dir, '8-demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi
        .fn()
        .mockRejectedValueOnce(new Error('Request failed (412) on .../forms/8: "Form #8 changed on WordPress since it was last read.'))
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await expect(
        (cmd as unknown as PushWithPushForm).pushForm(join(dir, '8-demo.json'), {id: 8, settings: {form_title: 'Demo'}}, task),
      ).rejects.toThrow('412')

      expect(task.output).toContain('Failed to push')
      expect((cmd as unknown as PushWithPushForm).failedCount).toBe(1)
    })

    it('records the failure and rethrows when reading the current revision itself fails (not a 404)', async () => {

      writeFileSync(join(dir, '8-demo.json'), JSON.stringify({id: 8, settings: {form_title: 'Demo'}}))
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockRejectedValueOnce(new Error('server error', {cause: {response: {statusCode: 500}}}))
      const put = vi.fn()
      ;(cmd as unknown as PushWithPushForm).wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await expect(
        (cmd as unknown as PushWithPushForm).pushForm(join(dir, '8-demo.json'), {id: 8, settings: {form_title: 'Demo'}}, task),
      ).rejects.toThrow('server error')

      expect(put).not.toHaveBeenCalled()
      expect(task.output).toContain('Failed to push')
      expect((cmd as unknown as PushWithPushForm).failedCount).toBe(1)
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
      // Empty site: the list read before the push gives nothing, one form lookup is a 404.
      const get = vi.fn(async (path: string): Promise<unknown[]> => {
        if (/\/forms\/?$/u.test(path)) return []
        throw notFoundError()
      })
      const post = vi.fn().mockResolvedValue({id: 12})
      const put = vi.fn().mockResolvedValue({})
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, post, put}
      return {cmd, logs, post, put}
    }

    function writeForm(name: string, data: Record<string, unknown>): void {
      mkdirSync(join(dir, 'forms'), {recursive: true})
      writeFileSync(join(dir, 'forms', name), JSON.stringify(data))
    }

    it('pushes every local form and reports success', async () => {
      writeForm('contact.json', {settings: {form_title: 'Contact'}})
      const {cmd, logs, post} = makeRunCmd()

      await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/forms', {settings: {form_title: 'Contact'}})
      expect(existsSync(join(dir, 'forms', '12-contact.json'))).toBe(true)
      expect(logs.log).toHaveBeenCalledWith('Pushing forms to https://acme.com')
      expect(logs.log).toHaveBeenCalledWith(`Forms path: ${join(dir, 'forms')}`)
      expect(logs.log).toHaveBeenCalledWith('Found 1 form to push')
      expect(logs.log).toHaveBeenCalledWith('All forms pushed.')
    })

    it('refuses a local id that is another form on a site it never pushed to', async () => {
      writeForm('3-mine.json', {id: 3, settings: {form_title: 'Mine'}})
      const {cmd, put} = makeRunCmd()
      const other = {id: 3, revision: 'r', settings: {form_title: 'Newsletter'}}
      const get = vi.fn(async (path: string): Promise<unknown> => (/\/forms\/?$/u.test(path) ? [other] : other))
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = get

      await expect(cmd.run()).rejects.toThrow('failed to push')
      expect(put).not.toHaveBeenCalled()
    })

    it('pushes the other forms around a refused one, then fails without a partial push report', async () => {
      writeForm('3-mine.json', {id: 3, settings: {form_title: 'Mine'}})
      writeForm('contact.json', {settings: {form_title: 'Contact'}})
      const {cmd, logs, post, put} = makeRunCmd()
      const other = {id: 3, revision: 'r', settings: {form_title: 'Newsletter'}}
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn(async (path: string): Promise<unknown> => (/\/forms\/?$/u.test(path) ? [other] : other))

      await expect(cmd.run()).rejects.toThrow('1 form failed to push.')
      expect(put).not.toHaveBeenCalled()
      expect(post).toHaveBeenCalledWith('loopress/v1/forms', {settings: {form_title: 'Contact'}})
      // A plan refusal is not a write that stopped partway.
      expect(logs.warn.mock.calls.flat().join('\n')).not.toContain('stopped partway')
    })

    it('replaces that form with --overwrite', async () => {
      writeForm('3-mine.json', {id: 3, settings: {form_title: 'Mine'}})
      const {cmd, put} = makeRunCmd()
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue({id: 3, revision: 'r', settings: {form_title: 'Newsletter'}})
      ;(cmd as unknown as {overwrite: boolean}).overwrite = true

      await cmd.run()

      expect(put).toHaveBeenCalled()
    })

    it('forwards --allow-notifications to every form payload', async () => {
      writeForm('contact.json', {settings: {form_title: 'Contact'}})
      const {cmd, post} = makeRunCmd(['--allow-notifications'])

      await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/forms', {allowNotifications: true, settings: {form_title: 'Contact'}})
    })

    it('neither writes nor reports success on a dry run', async () => {
      writeForm('contact.json', {settings: {form_title: 'Contact'}})
      const {cmd, logs, post} = makeRunCmd()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue([])

      await cmd.run()

      expect(post).not.toHaveBeenCalled()
      expect(logs.log).not.toHaveBeenCalledWith('All forms pushed.')
    })

    it('errors with the failed count instead of reporting success', async () => {
      writeForm('contact.json', {settings: {form_title: 'Contact'}})
      writeForm('quote.json', {settings: {form_title: 'Quote'}})
      const {cmd, logs, post} = makeRunCmd()
      post.mockRejectedValue(new Error('boom'))

      await expect(cmd.run()).rejects.toThrow('2 forms failed to push.')
      expect(logs.log).not.toHaveBeenCalledWith('All forms pushed.')
    })
  })
})
