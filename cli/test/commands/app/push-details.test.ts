import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Push from '../../../src/commands/app/push.js'
import {buildApp} from '../../../src/resources/app/build.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {notFoundError} from '../../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

// The build step itself is covered in test/resources/app/build.test.ts: here it only reports its command.
vi.mock('../../../src/resources/app/build.js', () => ({
  buildApp: vi.fn(async (_appDir: string, onStart?: (command: string) => void) => {
    onStart?.('npm run build')
    return 'npm run build'
  }),
}))

type PushInternals = {
  appDirNames(path: string, only?: string): Promise<string[]>
  dryRun: boolean
  pushApp(appDir: string, dirName: string, task?: {output: string}): Promise<unknown>
}

function scaffoldApp(root: string, name: string, config: Record<string, unknown> = {}): string {
  const appDir = join(root, name)
  mkdirSync(join(appDir, 'dist', 'assets'), {recursive: true})
  writeFileSync(join(appDir, 'loopress.app.json'), JSON.stringify(config))
  writeFileSync(join(appDir, 'dist', 'assets', 'app.js'), 'export const v = 1')
  writeFileSync(join(appDir, 'dist', 'index.html'), '<!doctype html><html><head><script type="module" src="/assets/app.js"></script></head><body></body></html>\n')
  return appDir
}

// Every value a task's output took, in order: progress lines are overwritten by the next one.
function recordingTask(): {output: string; outputs: string[]} {
  const outputs: string[] = []
  return {
    get output() {
      return outputs.at(-1) ?? ''
    },
    set output(value: string) {
      outputs.push(value)
    },
    outputs,
  }
}

class TestPush extends Push {
  protected override async guardProductionPush(): Promise<void> {}
  protected override async recordDeployment(): Promise<void> {}

  setup(localConfig: LoopressLocalConfig, siteConfig: EnvironmentConfig) {
    this.localConfig = localConfig
    this.siteConfig = siteConfig
    this.dryRun = false
  }
}

function make(root: string, argv: string[] = []) {
  const cmd = new TestPush(argv, fakeOclifConfig)
  cmd.setup({rootDir: root}, makeEnv('staging', 'https://acme.com'))
  const logs = silenceLogs(cmd)
  const get = vi.fn().mockRejectedValue(notFoundError())
  const post = vi.fn().mockResolvedValue({})
  const put = vi.fn().mockResolvedValue({})
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, post, put}
  return {cmd, get, internals: cmd as unknown as PushInternals, logs, post, put}
}

describe('app push details', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-app-push-details-'))
    vi.mocked(buildApp).mockClear()
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('builds first by default, reporting the build command, then each upload and the commit', async () => {
    const appDir = scaffoldApp(dir, 'search')
    const {internals} = make(dir)
    const task = recordingTask()

    const result = (await internals.pushApp(appDir, 'search', task)) as {buildId: string}

    expect(buildApp).toHaveBeenCalledWith(appDir, expect.any(Function))
    expect(task.outputs).toEqual([
      'search: building (npm run build)',
      'search: uploading assets/app.js (1/2)',
      'search: uploading index.html (2/2)',
      `search: uploaded 2 files, committed build ${result.buildId}`,
    ])
  })

  it('skips the build with --no-build', async () => {
    scaffoldApp(join(dir, 'apps'), 'search')
    const {cmd} = make(dir, ['--no-build'])

    await cmd.run()

    expect(buildApp).not.toHaveBeenCalled()
  })

  it('names what a dry run would upload, and returns nothing pushed', async () => {
    const appDir = scaffoldApp(dir, 'search')
    const {internals} = make(dir)
    internals.dryRun = true
    const task = recordingTask()

    expect(await internals.pushApp(appDir, 'search', task)).toBeUndefined()
    expect(await internals.pushApp(appDir, 'search')).toBeUndefined()

    expect(task.outputs.at(-1)).toMatch(/^\[dry-run\] search: would upload 2 files, then commit build \w+$/u)
  })

  it('returns no pushed app on a dry run, and titles each task with the app directory', async () => {
    scaffoldApp(join(dir, 'apps'), 'search')
    const {cmd} = make(dir)
    ;(cmd as unknown as {dryRun: boolean}).dryRun = true
    const runPushTasks = vi.spyOn(cmd as unknown as {runPushTasks: (items: string[], label: (item: string) => string) => Promise<void>}, 'runPushTasks')

    expect(await cmd.run()).toEqual({changes: [{files: 2, id: 'search', status: 'created'}], pushed: [], status: 'dry-run'})
    const [items, label] = runPushTasks.mock.calls[0] ?? []
    expect(items?.map((item) => label?.(item))).toEqual(['search'])
  })

  it('names the app and the file when an upload fails', async () => {
    const appDir = scaffoldApp(dir, 'search')
    const {cmd, internals, put} = make(dir)
    put.mockRejectedValue(new Error('disk full'))
    const warn = vi.mocked(cmd.warn)

    await expect(internals.pushApp(appDir, 'search', recordingTask())).rejects.toThrow('disk full')

    expect(warn).toHaveBeenCalledWith('  search: failed to upload assets/app.js: disk full')
  })

  it('warns about an ignored crossOrigin when the commit answers nothing', async () => {
    const appDir = scaffoldApp(dir, 'search', {crossOrigin: 'same-origin'})
    const {cmd, internals, post} = make(dir)
    post.mockResolvedValue(undefined)

    await internals.pushApp(appDir, 'search', recordingTask())

    expect(vi.mocked(cmd.warn)).toHaveBeenCalledWith(expect.stringContaining('search: crossOrigin "same-origin" was not applied'))
  })

  it('still pushes, without a snapshot, when the site cannot list its apps', async () => {
    scaffoldApp(join(dir, 'apps'), 'search')
    const {cmd, get, logs} = make(dir)
    get.mockImplementation(async (path: string) => {
      if (path === 'loopress/v1/apps') throw new Error('listing down')
      throw notFoundError()
    })

    expect((await cmd.run()).status).toBe('success')
    expect(logs.warn).toHaveBeenCalledWith('Could not read the apps on the site, this push saves no rollback snapshot: listing down')
  })

  describe('appDirNames', () => {
    it('sorts the apps by locale, not by code point', async () => {
      scaffoldApp(dir, 'Zeta')
      scaffoldApp(dir, 'alpha')

      expect(await make(dir).internals.appDirNames(dir)).toEqual(['alpha', 'Zeta'])
    })

    it('names the config file to create when the directory is missing', async () => {
      const missing = join(dir, 'missing')

      await expect(make(dir).internals.appDirNames(missing)).rejects.toThrow(
        `Apps directory not found: ${missing}. Create ${join(missing, '<name>', 'loopress.app.json')} first.`,
      )
    })

    it('fails on a path that cannot be listed for another reason', async () => {
      writeFileSync(join(dir, 'file'), '')

      await expect(make(dir).internals.appDirNames(join(dir, 'file'))).rejects.toThrow(/ENOTDIR/u)
    })
  })
})
