import {Buffer} from 'node:buffer'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Push from '../../../src/commands/app/push.js'
import {loadAppManifest} from '../../../src/resources/app/manifest.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

type AppFile = {path: string; sha256: string; size: number}
type PushInternals = {
  appDirNames(path: string, only?: string): Promise<string[]>
  beforeState?: Map<string, unknown>
  dryRun: boolean
  pushApp(appDir: string, dirName: string, task?: {output: string}): Promise<unknown>
  remoteManifest(name: string): Promise<undefined | {files?: AppFile[]}>
  uploadAsset(name: string, distDir: string, file: AppFile): Promise<void>
  wpClient: {get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>}
}

// A minimal built SPA: index.html declaring one module script and one stylesheet, plus the
// two asset files. Enough for loadAppManifest() to build a real manifest.
function scaffoldApp(root: string, name: string, js = 'export const v = 1'): string {
  const appDir = join(root, name)
  mkdirSync(join(appDir, 'dist', 'assets'), {recursive: true})
  writeFileSync(join(appDir, 'loopress.app.json'), '{}\n')
  writeFileSync(join(appDir, 'dist', 'assets', 'app.js'), js)
  writeFileSync(join(appDir, 'dist', 'assets', 'app.css'), 'body{margin:0}')
  writeFileSync(
    join(appDir, 'dist', 'index.html'),
    '<!doctype html><html><head>' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<script type="module" src="/assets/app.js"></script>' +
      '</head><body></body></html>\n',
  )
  return appDir
}

function makeCmd() {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  const internals = cmd as unknown as PushInternals
  internals.wpClient = {get: vi.fn(), post: vi.fn().mockResolvedValue({}), put: vi.fn().mockResolvedValue({})}
  return {cmd, internals}
}

const notFound = {cause: {response: {statusCode: 404}}}

describe('app push', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-app-push-test-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('appDirNames', () => {
    it('returns every subdirectory that holds a loopress.app.json, sorted', async () => {
      scaffoldApp(dir, 'search')
      scaffoldApp(dir, 'portal')
      mkdirSync(join(dir, 'not-an-app'))

      const {internals} = makeCmd()

      expect(await internals.appDirNames(dir)).toEqual(['portal', 'search'])
    })

    it('narrows to a single app when a name is given', async () => {
      scaffoldApp(dir, 'search')
      scaffoldApp(dir, 'portal')

      const {internals} = makeCmd()

      expect(await internals.appDirNames(dir, 'search')).toEqual(['search'])
    })

    it('errors when the named app has no directory', async () => {
      scaffoldApp(dir, 'search')
      const {internals} = makeCmd()

      await expect(internals.appDirNames(dir, 'ghost')).rejects.toThrow('No app "ghost"')
    })

    it('errors when the apps directory does not exist', async () => {
      const {internals} = makeCmd()

      await expect(internals.appDirNames(join(dir, 'missing'))).rejects.toThrow('Apps directory not found')
    })

    it('refuses two folders that declare the same name, unless one is asked for', async () => {
      scaffoldApp(dir, 'folder')
      writeFileSync(join(dir, 'folder', 'loopress.app.json'), '{"name": "search"}')
      scaffoldApp(dir, 'search')
      const {internals} = makeCmd()

      await expect(internals.appDirNames(dir)).rejects.toThrow('Several app folders declare the same name: "search" (folder, search).')
      expect(await internals.appDirNames(dir, 'folder')).toEqual(['folder'])
    })

    it('errors when the directory has no apps at all', async () => {
      const {internals} = makeCmd()

      await expect(internals.appDirNames(dir)).rejects.toThrow('No apps found')
    })
  })

  describe('remoteManifest', () => {
    it('returns the committed manifest from the manifest endpoint', async () => {
      const {internals} = makeCmd()
      const files = [{path: 'assets/app.js', sha256: 'a'.repeat(64), size: 3}]
      internals.wpClient.get.mockResolvedValueOnce({buildId: 'b', files})

      expect(await internals.remoteManifest('search')).toEqual({buildId: 'b', files})
      expect(internals.wpClient.get).toHaveBeenCalledWith('loopress/v1/apps/search/manifest')
    })

    it('treats a 404 (app never pushed) as an empty remote', async () => {
      const {internals} = makeCmd()
      internals.wpClient.get.mockRejectedValueOnce(notFound)

      expect(await internals.remoteManifest('search')).toBeUndefined()
    })

    it('rethrows any non-404 error', async () => {
      const {internals} = makeCmd()
      internals.wpClient.get.mockRejectedValueOnce(new Error('boom'))

      await expect(internals.remoteManifest('search')).rejects.toThrow('boom')
    })
  })

  describe('uploadAsset', () => {
    it('PUTs the file base64-encoded to the assets endpoint', async () => {
      scaffoldApp(dir, 'search', 'export const v = 42')
      const {internals} = makeCmd()

      await internals.uploadAsset('search', join(dir, 'search', 'dist'), {
        path: 'assets/app.js',
        sha256: 'x',
        size: 0,
      })

      expect(internals.wpClient.put).toHaveBeenCalledWith('loopress/v1/apps/search/assets', {
        content: Buffer.from('export const v = 42').toString('base64'),
        encoding: 'base64',
        path: 'assets/app.js',
      })
    })
  })

  describe('pushApp', () => {
    it('uploads every file then commits the manifest for a brand-new app', async () => {
      const appDir = scaffoldApp(dir, 'search')
      const {internals} = makeCmd()
      internals.wpClient.get.mockRejectedValue(notFound) // no remote manifest yet
      const task = {output: ''}

      const result = await internals.pushApp(appDir, 'search', task)

      expect(internals.wpClient.put).toHaveBeenCalledTimes(3) // index.html + app.js + app.css
      const [commitPath, manifest] = internals.wpClient.post.mock.calls[0] ?? []
      expect(commitPath).toBe('loopress/v1/apps/search/commit')
      expect(manifest).toMatchObject({name: 'search', routing: 'hash', entry: {scripts: ['assets/app.js']}})
      expect(result).toMatchObject({name: 'search', uploaded: 3})
      expect(task.output).toContain('committed build')
    })

    it('uploads nothing when the bundle cannot be kept for the undo point', async () => {
      const appDir = scaffoldApp(dir, 'search')
      const {internals} = makeCmd()
      internals.beforeState = new Map()
      // The file goes away once the manifest is built, so keeping the bundle fails.
      internals.wpClient.get = vi.fn(async () => {
        rmSync(join(appDir, 'dist', 'assets', 'app.js'))
        throw Object.assign(new Error('not found'), notFound)
      })

      await expect(internals.pushApp(appDir, 'search', {output: ''})).rejects.toThrow(/could not keep a copy of the bundle/u)
      expect(internals.wpClient.put).not.toHaveBeenCalled()
      expect(internals.wpClient.post).not.toHaveBeenCalled()
    })

    it('warns when the plugin commits the build but does not echo the crossOrigin it was sent', async () => {
      const appDir = scaffoldApp(dir, 'search')
      writeFileSync(join(appDir, 'loopress.app.json'), JSON.stringify({crossOrigin: 'same-origin'}))
      const {cmd, internals} = makeCmd()
      internals.wpClient.get.mockRejectedValue(notFound)
      const warn = vi.spyOn(cmd, 'warn')

      await internals.pushApp(appDir, 'search', {output: ''})
      expect(internals.wpClient.post.mock.calls[0]?.[1]).toMatchObject({crossOrigin: 'same-origin'})
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('crossOrigin "same-origin" was not applied'))

      warn.mockClear()
      internals.wpClient.post.mockResolvedValue({crossOrigin: 'same-origin'})
      await internals.pushApp(appDir, 'search', {output: ''})
      expect(warn).not.toHaveBeenCalled()
    })

    it('uploads nothing and makes no request on a dry run', async () => {
      const appDir = scaffoldApp(dir, 'search')
      const {internals} = makeCmd()
      internals.dryRun = true
      internals.wpClient.get.mockRejectedValue(notFound)
      const task = {output: ''}

      const result = await internals.pushApp(appDir, 'search', task)

      expect(internals.wpClient.put).not.toHaveBeenCalled()
      expect(internals.wpClient.post).not.toHaveBeenCalled()
      expect(result).toBeUndefined()
      expect(task.output).toContain('[dry-run]')
    })

    it('reports "up to date" on a dry run when the remote already matches, not the "would upload" wording', async () => {
      const appDir = scaffoldApp(dir, 'search')
      const {internals} = makeCmd()
      internals.wpClient.get.mockRejectedValueOnce(notFound)
      await internals.pushApp(appDir, 'search')
      const committed = internals.wpClient.post.mock.calls[0]?.[1] as {files: AppFile[]}
      internals.wpClient.get.mockResolvedValue({...committed, crossOrigin: null, intact: true})
      internals.dryRun = true
      const task = {output: ''}

      const result = await internals.pushApp(appDir, 'search', task)

      expect(result).toBeUndefined()
      expect(task.output).toContain('up to date')
      expect(task.output).not.toContain('would upload')
    })

    it('routes a manifest-loading failure through reportTaskFailure and rethrows', async () => {
      mkdirSync(dir, {recursive: true}) // an app directory with no loopress.app.json at all
      const {internals} = makeCmd()
      const task = {output: ''}

      await expect(internals.pushApp(dir, 'broken', task)).rejects.toThrow()

      expect(task.output).toContain('broken:')
      expect((internals as unknown as {failedCount: number}).failedCount).toBe(1)
    })

    it('routes a commit failure through reportTaskFailure and rethrows, after the files were uploaded', async () => {
      const appDir = scaffoldApp(dir, 'search')
      const {internals} = makeCmd()
      internals.wpClient.get.mockRejectedValueOnce(notFound)
      internals.wpClient.post.mockRejectedValueOnce(new Error('commit boom'))
      const task = {output: ''}

      await expect(internals.pushApp(appDir, 'search', task)).rejects.toThrow('commit boom')

      expect(internals.wpClient.put).toHaveBeenCalledTimes(3)
      expect(task.output).toContain('commit failed')
      expect((internals as unknown as {failedCount: number}).failedCount).toBe(1)
    })

    it('uploads every file again when the site says its files no longer match', async () => {
      const appDir = scaffoldApp(dir, 'search')
      const {internals} = makeCmd()
      internals.wpClient.get.mockRejectedValueOnce(notFound)
      await internals.pushApp(appDir, 'search')
      const committed = internals.wpClient.post.mock.calls[0]?.[1] as {files: AppFile[]}
      internals.wpClient.put.mockClear()
      internals.wpClient.get.mockResolvedValue({...committed, crossOrigin: null, intact: false})

      await internals.pushApp(appDir, 'search')

      expect(internals.wpClient.put).toHaveBeenCalledTimes(committed.files.length)
    })

    it('neither uploads nor commits when the site already runs this build', async () => {
      const appDir = scaffoldApp(dir, 'search')
      const {internals} = makeCmd()
      internals.wpClient.get.mockRejectedValueOnce(notFound)

      await internals.pushApp(appDir, 'search')
      const committed = internals.wpClient.post.mock.calls[0]?.[1] as {files: AppFile[]}
      internals.wpClient.put.mockClear()
      internals.wpClient.post.mockClear()
      internals.wpClient.get.mockResolvedValue({...committed, crossOrigin: null, intact: true})

      const task = {output: ''}
      const result = await internals.pushApp(appDir, 'search', task)

      expect(internals.wpClient.put).not.toHaveBeenCalled()
      expect(internals.wpClient.post).not.toHaveBeenCalled()
      expect(result).toMatchObject({name: 'search', uploaded: 0})
      expect(task.output).toContain('already up to date')
    })

    it('commits without uploading when only a setting of the build changed', async () => {
      const appDir = scaffoldApp(dir, 'search')
      const {internals} = makeCmd()
      internals.wpClient.get.mockRejectedValueOnce(notFound)

      await internals.pushApp(appDir, 'search')
      const committed = internals.wpClient.post.mock.calls[0]?.[1] as {files: AppFile[]}
      internals.wpClient.put.mockClear()
      internals.wpClient.post.mockClear()
      internals.wpClient.get.mockResolvedValue({...committed, crossOrigin: null, mountSelector: '#elsewhere'})

      await internals.pushApp(appDir, 'search')

      expect(internals.wpClient.put).not.toHaveBeenCalled()
      expect(internals.wpClient.post).toHaveBeenCalledTimes(1)
    })
  })

  describe('run', () => {
    class TestPush extends Push {
      protected override async guardProductionPush(): Promise<void> {}
      protected override async recordDeployment(): Promise<void> {}

      setup(localConfig: LoopressLocalConfig, siteConfig: EnvironmentConfig) {
        this.localConfig = localConfig
        this.siteConfig = siteConfig
        this.dryRun = false
      }
    }

    // resolveResourceDir('app', ...) joins rootDir with the (default) "apps" subdirectory, so apps are
    // scaffolded under <dir>/apps/<name> here, not directly under <dir> like the pushApp-level
    // tests above (those call pushApp() directly with an explicit appDir, bypassing resolution).
    let appsRoot: string

    beforeEach(() => {
      appsRoot = join(dir, 'apps')
    })

    function make(argv: string[] = []) {
      const cmd = new TestPush(argv, fakeOclifConfig)
      cmd.setup({rootDir: dir}, makeEnv('production', 'https://acme.com'))
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockRejectedValue(notFound)
      const post = vi.fn().mockResolvedValue({})
      const put = vi.fn().mockResolvedValue({})
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, post, put}
      return {cmd, get, logs, post, put}
    }

    it('pushes every app, logs the banner and found count, and reports success', async () => {
      scaffoldApp(appsRoot, 'search')
      const {cmd, logs, post} = make()

      const result = await cmd.run()

      expect(logs.log).toHaveBeenCalledWith('Pushing apps to https://acme.com')
      expect(logs.log).toHaveBeenCalledWith(`Apps path: ${appsRoot}`)
      expect(logs.log).toHaveBeenCalledWith('Found 1 app to push')
      expect(logs.log).toHaveBeenCalledWith('All apps pushed.')
      expect(post).toHaveBeenCalledWith('loopress/v1/apps/search/commit', expect.objectContaining({name: 'search'}))
      expect(result.status).toBe('success')
      expect(result.pushed).toEqual([{buildId: expect.any(String), name: 'search', uploaded: 3}])
    })

    it('errors with the failed count instead of reporting success when an app fails to push', async () => {
      scaffoldApp(appsRoot, 'search')
      const {cmd, post} = make()
      post.mockRejectedValue(new Error('commit boom'))

      await expect(cmd.run()).rejects.toThrow(/1 app.*failed to push/u)
    })

    it('does not push or record success on a dry run', async () => {
      scaffoldApp(appsRoot, 'search')
      const {cmd, put} = make()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true

      const result = await cmd.run()

      expect(put).not.toHaveBeenCalled()
      expect(result.status).toBe('dry-run')
    })

    it('lists on a dry run what each app would become on the site', async () => {
      for (const name of ['known', 'new', 'same']) scaffoldApp(appsRoot, name)
      const same = await loadAppManifest(join(appsRoot, 'same'), 'same')
      const {cmd, get} = make()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      get.mockImplementation(async (path: string) => {
        if (path.includes('/same/')) return {...same.manifest, crossOrigin: null, intact: true}
        if (path.includes('/known/')) return {...same.manifest, buildId: 'older', files: [], intact: true, name: 'known'}
        throw new Error('Not found', notFound)
      })

      const {changes} = await cmd.run()

      expect(changes).toEqual([
        {files: expect.any(Number), id: 'known', site: 'older', status: 'changed'},
        {files: expect.any(Number), id: 'new', status: 'created'},
        {id: 'same', status: 'unchanged'},
      ])
    })

    it('narrows to the single named app given as an argument', async () => {
      scaffoldApp(appsRoot, 'search')
      scaffoldApp(appsRoot, 'portal')
      const {cmd, logs} = make(['search'])

      const result = await cmd.run()

      expect(logs.log).toHaveBeenCalledWith('Found 1 app to push')
      expect(result.pushed.map((p) => p.name)).toEqual(['search'])
    })
  })
})
