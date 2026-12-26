import {spawnSync} from 'cross-spawn'
import got from 'got'
import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {API_URL} from '../../src/adapters/cloud/api-client.js'
import {type LoopressLocalConfig} from '../../src/adapters/files/loopress-config.js'
import Push from '../../src/commands/push.js'
import {PruneRefusedError} from '../../src/core/php-files-command.js'
import {PushCommand} from '../../src/core/push-command.js'
import {makeCapabilities, stubCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('node:child_process', () => ({execFileSync: vi.fn()}))
vi.mock('got', () => ({default: {post: vi.fn()}}))
vi.mock('cross-spawn', () => ({spawnSync: vi.fn()}))
vi.mock('../../src/adapters/files/executable.js', () => ({findExecutable: () => '/usr/bin/git'}))

// Answers every git call, `status --porcelain` with what `changes` holds at the time of the call.
const tree = {changes: ''}
function mockGit() {
  vi.mocked(spawnSync).mockImplementation(((_cmd: string, args: string[]) => ({status: 0, stdout: args[0] === 'status' ? tree.changes : 'abc123'})) as never)
}

const siteConfig = {...makeEnv('staging', 'https://staging.acme.com'), apiEnvironmentId: 'api-env-1'}

// A step as `lps push` runs it in process: it records its own success through the real method.
class Step extends PushCommand {
  override id = 'option:push'
  async record(status: 'failure' | 'success'): Promise<void> {
    this.siteConfig = siteConfig
    await this.recordDeployment(status)
  }

  async run(): Promise<void> {}
}

class TestPush extends Push {
  setup(localConfig: LoopressLocalConfig) {
    this.dryRun = false
    this.siteConfig = siteConfig
    this.localConfig = localConfig
  }
}

function make(localConfig: LoopressLocalConfig = {}) {
  const cmd = new TestPush([], fakeOclifConfig)
  ;(cmd as unknown as {id: string}).id = 'push'
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: vi.fn(async () => [])}
  stubCapabilities(cmd, makeCapabilities())
  cmd.setup(localConfig)
  silenceLogs(cmd)
  return cmd
}

describe('push deployment record', () => {
  let projectDir: string

  beforeEach(() => {
    resetFakeOclifConfig()
    vi.clearAllMocks()
    vi.stubEnv('LOOPRESS_TOKEN', 'tok')
    vi.mocked(got.post).mockReset().mockResolvedValue({})
    vi.mocked(execFileSync).mockReset().mockImplementation(() => {
      throw new Error('not a git repository')
    })
    vi.mocked(spawnSync).mockReset().mockImplementation((() => ({status: 128, stdout: ''})) as never)
    projectDir = mkdtempSync(join(tmpdir(), 'lps-push-record-'))
    for (const dir of ['options', 'menus']) {
      mkdirSync(join(projectDir, dir))
      writeFileSync(join(projectDir, dir, '.keep'), '')
    }

    vi.spyOn(process, 'cwd').mockReturnValue(projectDir)
  })

  afterEach(() => {
    vi.mocked(process.cwd).mockRestore()
    vi.unstubAllEnvs()
    rmSync(projectDir, {force: true, recursive: true})
  })

  it('posts one record with every step in order, however many steps ran', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async () => {
      await new Step([], fakeOclifConfig).record('success')
      return {}
    })

    await make().run()

    expect(got.post).toHaveBeenCalledTimes(1)
    const [url, options] = vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: {command: string; status: string; steps: Array<{command: string; status: string}>}; timeout: unknown}]
    expect(url).toBe(`${API_URL}/deployments`)
    expect(options.timeout).toEqual({request: 3000})
    expect(options.json).toMatchObject({command: 'push', status: 'success', url: siteConfig.url})
    const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
    expect(ran).toEqual(['menu:push', 'option:push'])
    expect(options.json.steps.filter((step) => step.status === 'pushed').map((step) => step.command)).toEqual(ran)
    expect(options.json.steps.find((step) => step.command === 'plugin:push')).toEqual({command: 'plugin:push', status: 'skipped'})
  })

  it('posts nothing when the environment is not linked to Loopress', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async () => ({}))
    const unlinked = {...siteConfig, apiEnvironmentId: undefined}
    const cmd = make()
    ;(cmd as unknown as {siteConfig: unknown}).siteConfig = unlinked

    await cmd.run()

    expect(got.post).not.toHaveBeenCalled()
  })

  it('posts a failure record ending at the failed step, the next ones absent', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id: string) => {
      if (id === 'option:push') {
        const step = new Step([], fakeOclifConfig)
        await step.catch(new Error('boom')).catch(() => {})
        throw new Error('boom')
      }

      return {}
    })

    await expect(make().run()).rejects.toThrow('option')

    expect(got.post).toHaveBeenCalledTimes(1)
    const {json} = (vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: {status: string; steps: Array<{command: string; status: string}>}}])[1]
    expect(json.status).toBe('failure')
    const last = json.steps.at(-1)
    expect(last).toEqual({command: 'option:push', status: 'failed'})
    expect(json.steps.map((step) => step.command)).not.toContain('snippet:push')
  })

  it('names every step of the record by its command, and posts nothing on a dry run', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const live = make()
    await live.run()

    const {json} = (vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: {steps: Array<{command: string}>}}])[1]
    expect(json.steps.map((step) => step.command)).toEqual(expect.arrayContaining(['plugin:push', 'cpt:push', 'option:push']))
    expect(json.steps.every((step) => step.command.endsWith(':push'))).toBe(true)
    vi.mocked(got.post).mockClear()

    const dry = make()
    ;(dry as unknown as {dryRun: boolean}).dryRun = true
    await dry.run()

    expect(got.post).not.toHaveBeenCalled()
  })

  it('keeps a record of its own for a step run alone, without steps', async () => {
    await new Step([], fakeOclifConfig).record('success')

    expect(got.post).toHaveBeenCalledTimes(1)
    const {json} = (vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: Record<string, unknown>}])[1]
    expect(json).toMatchObject({command: 'option:push', status: 'success'})
    expect(json).not.toHaveProperty('steps')
  })

  it('adds the plugin inventory a step handed over, and nothing when none did', async () => {
    class PluginStep extends Step {
      override id = 'plugin:push'
    }

    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async () => {
      const step = new PluginStep([], fakeOclifConfig)
      ;(step as unknown as {localConfig: LoopressLocalConfig}).localConfig = {plugins: {akismet: '5.3.3'}}
      await step.record('success')
      return {}
    })
    await make().run()
    expect((vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: unknown}])[1].json).toMatchObject({plugins: [{slug: 'akismet', version: '5.3.3'}]})
    vi.mocked(got.post).mockClear()

    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    await make().run()
    expect((vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: Record<string, unknown>}])[1].json).not.toHaveProperty('plugins')
  })

  it.each([
    ['', false],
    [' M menus/main.json', true],
  ])('records the tree as it was before the first step (%j), whatever the steps write', async (before, dirty) => {
    tree.changes = before
    mockGit()
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async () => {
      tree.changes = ' M options/blogname.json'
      return {}
    })

    await make().run()

    expect((vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: unknown}])[1].json).toMatchObject({commit: 'abc123', dirty})
  })

  it('reads nothing from Git for an environment not linked to Loopress', async () => {
    mockGit()
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const cmd = make()
    ;(cmd as unknown as {siteConfig: unknown}).siteConfig = {...siteConfig, apiEnvironmentId: undefined}

    await cmd.run()

    expect(spawnSync).not.toHaveBeenCalled()
  })

  it('lets a step run alone afterwards post its own record again', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    await make().run()
    vi.mocked(got.post).mockClear()

    await new Step([], fakeOclifConfig).record('success')

    expect(got.post).toHaveBeenCalledTimes(1)
  })

  it('posts a failure record when a prune was refused', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id: string) => {
      if (id === 'menu:push') throw new PruneRefusedError('Refusing to prune: x.')
      return {}
    })

    await expect(make().run()).rejects.toThrow('refused')

    expect((vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: {status: string}}])[1].json.status).toBe('failure')
  })
})
