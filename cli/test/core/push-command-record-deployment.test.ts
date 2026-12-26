import {ux} from '@oclif/core'
import {spawnSync} from 'cross-spawn'
import got from 'got'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {API_URL} from '../../src/adapters/cloud/api-client.js'
import {authManager} from '../../src/config/auth.manager.js'
import {LoopressCommand} from '../../src/core/base.js'
import {PushCommand} from '../../src/core/push-command.js'

vi.mock('cross-spawn', () => ({spawnSync: vi.fn()}))
const executables = vi.hoisted(() => {
  const paths: {git: string | undefined} = {git: '/usr/bin/git'}
  return paths
})
vi.mock('../../src/adapters/files/executable.js', () => ({findExecutable: (name: string) => (name === 'git' ? executables.git : undefined)}))
const spinner = vi.hoisted(() => ({messages: [] as string[]}))
vi.mock('../../src/render/spinner.js', () => ({
  async withSpinner(message: string, work: () => Promise<unknown>) {
    spinner.messages.push(message)
    return work()
  },
}))
vi.mock('got', () => ({default: {post: vi.fn()}}))

// The real recordDeployment(), which push-command.test.ts stubs out on its TestPush.
class TestPush extends PushCommand {
  async run(): Promise<void> {}

  async testRecordDeployment(status: 'failure' | 'success') {
    this.siteConfig = {addedAt: '2024-01-01', apiEnvironmentId: 'api-env-1', name: 'production', type: 'production', url: 'https://acme.com'}
    await this.recordDeployment(status)
  }
}

function spawnResult(stdout: string | undefined, status = 0): never {
  const result = {output: [], pid: 0, signal: null, status, stderr: '', stdout: stdout ?? ''}
  return result as never
}

// Answers each git call with the stdout the handler returns for its arguments.
function mockGit(handler: (args: string[]) => string) {
  vi.mocked(spawnSync).mockImplementation(((_cmd: string, args: string[]) => spawnResult(handler(args))) as never)
}

describe('PushCommand.recordDeployment()', () => {
  beforeEach(() => {
    vi.mocked(got.post).mockReset().mockResolvedValue({})
    vi.mocked(spawnSync).mockReset().mockImplementation(() => spawnResult(undefined, 128))
    // Stubbing first lets unstubAllEnvs() restore a real LOOPRESS_TOKEN after the delete.
    vi.stubEnv('LOOPRESS_TOKEN', '')
    delete process.env.LOOPRESS_TOKEN
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('posts the status and site URL to the console API with the LOOPRESS_TOKEN env var', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')

    await new TestPush([], {} as never).testRecordDeployment('success')

    expect(got.post).toHaveBeenCalledWith(`${API_URL}/deployments`, {
      headers: {Authorization: 'Bearer env-token'},
      json: {command: undefined, status: 'success', url: 'https://acme.com'},
      timeout: {request: 3000},
    })
  })

  it('falls back to the stored console login token', async () => {
    vi.spyOn(authManager, 'getAuth').mockReturnValue({token: 'stored-token'} as never)

    await new TestPush([], {} as never).testRecordDeployment('failure')

    expect(got.post).toHaveBeenCalledWith(
      `${API_URL}/deployments`,
      expect.objectContaining({
        headers: {Authorization: 'Bearer stored-token'},
        json: {command: undefined, status: 'failure', url: 'https://acme.com'},
      }),
    )
  })

  it('sends the command id, the HEAD commit and a clean tree', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
    mockGit((args: string[]) => (args[0] === 'rev-parse' ? 'abc123\n' : ''))
    const command = new TestPush([], {} as never)
    command.id = 'theme:push'

    await command.testRecordDeployment('success')

    expect(got.post).toHaveBeenCalledWith(
      `${API_URL}/deployments`,
      expect.objectContaining({json: {command: 'theme:push', commit: 'abc123', dirty: false, status: 'success', url: 'https://acme.com'}}),
    )
  })

  it('sends the subject line of the HEAD commit', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
    mockGit((args: string[]) => {
      if (args[0] === 'rev-parse') return 'abc123\n'
      if (args[0] === 'log') return 'feat: add the order form\n'
      return ''
    })

    await new TestPush([], {} as never).testRecordDeployment('success')

    expect(got.post).toHaveBeenCalledWith(
      `${API_URL}/deployments`,
      expect.objectContaining({json: expect.objectContaining({commit: 'abc123', commitSubject: 'feat: add the order form'})}),
    )
  })

  it('flags a dirty working tree', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
    mockGit((args: string[]) => (args[0] === 'rev-parse' ? 'abc123\n' : ' M style.css\n'))

    await new TestPush([], {} as never).testRecordDeployment('success')

    expect(got.post).toHaveBeenCalledWith(
      `${API_URL}/deployments`,
      expect.objectContaining({json: expect.objectContaining({commit: 'abc123', dirty: true})}),
    )
  })

  it('omits commit and dirty outside a Git repository', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')

    await new TestPush([], {} as never).testRecordDeployment('success')

    const [, options] = vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: Record<string, unknown>}]
    expect(options.json).not.toHaveProperty('commit')
    expect(options.json).not.toHaveProperty('dirty')
    expect(options.json).not.toHaveProperty('commitSubject')
  })

  describe('the Git state', () => {
    const git: Record<string, {error?: Error; status?: number; stdout: string}> = {}

    beforeEach(() => {
      vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
      executables.git = '/usr/bin/git'
      Object.assign(git, {log: {stdout: 'feat: x\n'}, 'rev-parse': {stdout: 'abc123\n'}, status: {stdout: ''}})
      vi.mocked(spawnSync).mockImplementation(((_cmd: string, args: string[]) => ({status: 0, ...git[args[0] ?? '']})) as never)
    })

    afterEach(() => {
      executables.git = '/usr/bin/git'
    })

    async function sent(): Promise<Record<string, unknown>> {
      await new TestPush([], {} as never).testRecordDeployment('success')
      const [, options] = vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: Record<string, unknown>}]
      return Object.fromEntries(Object.entries(options.json).filter(([key]) => ['commit', 'commitSubject', 'dirty'].includes(key)))
    }

    it('reads the HEAD commit, its subject and the uncommitted changes, silently and within 2 seconds', async () => {
      spinner.messages = []
      expect(await sent()).toEqual({commit: 'abc123', commitSubject: 'feat: x', dirty: false})

      const options = {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000}
      expect(vi.mocked(spawnSync).mock.calls).toEqual([
        ['/usr/bin/git', ['rev-parse', 'HEAD'], options],
        ['/usr/bin/git', ['log', '-1', '--format=%s'], options],
        ['/usr/bin/git', ['status', '--porcelain', '--untracked-files=normal'], options],
      ])
      expect(spinner.messages).toEqual(['Recording the deployment'])
    })

    it('cuts the subject at the 255 characters the api accepts', async () => {
      git.log = {stdout: 'x'.repeat(300)}
      expect((await sent()).commitSubject).toBe('x'.repeat(255))
    })

    it('is left out when git is not installed', async () => {
      executables.git = undefined
      expect(await sent()).toEqual({})
    })

    it('is left out when there is no HEAD commit', async () => {
      git['rev-parse'] = {stdout: '\n'}
      expect(await sent()).toEqual({})
    })

    it.each(['rev-parse', 'log', 'status'])('is left out when git %s fails or times out', async (command) => {
      git[command] = {status: 1, stdout: 'partial'}
      expect(await sent()).toEqual({})

      vi.mocked(got.post).mockClear()
      git[command] = {error: new Error('ETIMEDOUT'), status: 0, stdout: 'partial'}
      expect(await sent()).toEqual({})
    })
  })

  it('sends the plugins of loopress.json after a plugin:push', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
    const command = new TestPush([], {} as never)
    command.id = 'plugin:push'
    Object.assign(command, {localConfig: {plugins: {akismet: '5.3.3', hello: {active: false, version: 'latest'}}}})

    await command.testRecordDeployment('success')

    const [, options] = vi.mocked(got.post).mock.calls[0] as unknown as [string, {json: Record<string, unknown>}]
    expect(options.json.plugins).toEqual([
      {active: true, slug: 'akismet', version: '5.3.3'},
      {active: false, slug: 'hello', version: 'latest'},
    ])
  })

  it('sends no plugins for another command or a failed plugin:push', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
    const other = new TestPush([], {} as never)
    other.id = 'acf:push'
    Object.assign(other, {localConfig: {plugins: {akismet: '5.3.3'}}})
    const failed = new TestPush([], {} as never)
    failed.id = 'plugin:push'
    Object.assign(failed, {localConfig: {plugins: {akismet: '5.3.3'}}})

    await other.testRecordDeployment('success')
    await failed.testRecordDeployment('failure')

    for (const [, options] of vi.mocked(got.post).mock.calls as unknown as Array<[string, {json: Record<string, unknown>}]>) {
      expect(options.json).not.toHaveProperty('plugins')
    }
  })

  it('records nothing without any token', async () => {
    vi.spyOn(authManager, 'getAuth').mockReturnValue(null)

    await new TestPush([], {} as never).testRecordDeployment('success')

    expect(got.post).not.toHaveBeenCalled()
  })

  it('never lets a recording failure interrupt the push', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
    vi.mocked(got.post).mockRejectedValueOnce(new Error('console down'))

    await expect(new TestPush([], {} as never).testRecordDeployment('success')).resolves.toBeUndefined()
  })
})

// A single resource's push: init(), a run that writes in the project, then the record.
class WritingPush extends PushCommand {
  write = () => {}

  async run(): Promise<void> {
    this.write()
    await this.recordDeployment('success')
  }
}

describe('PushCommand: the Git state of a single push', () => {
  beforeEach(() => {
    vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
    vi.mocked(got.post).mockReset().mockResolvedValue({})
    executables.git = '/usr/bin/git'
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  async function push(before: string, environment: {apiEnvironmentId?: string}) {
    let changes = before
    mockGit((args: string[]) => (args[0] === 'status' ? changes : 'abc123'))
    const command = new WritingPush([], {} as never)
    command.write = () => {
      changes = '?? snippets/12-new.json'
    }

    // The base init() resolves a real project: stand in for it.
    vi.spyOn(LoopressCommand.prototype, 'init').mockImplementation(async function (this: LoopressCommand) {
      Object.assign(this, {siteConfig: {addedAt: '2024-01-01', name: 'staging', type: 'staging', url: 'https://acme.com', ...environment}})
    })
    vi.spyOn(command as unknown as {parse(): Promise<unknown>}, 'parse').mockResolvedValue({flags: {}})
    await command.init()
    await command.run()
  }

  it.each([
    ['', false],
    [' M style.css', true],
  ])('sends the tree as it was before the push wrote (%j)', async (before, dirty) => {
    await push(before, {apiEnvironmentId: 'api-env-1'})

    expect(got.post).toHaveBeenCalledWith(`${API_URL}/deployments`, expect.objectContaining({json: expect.objectContaining({commit: 'abc123', dirty})}))
  })

  it('reads nothing from Git for an environment not linked to Loopress', async () => {
    vi.mocked(spawnSync).mockReset()

    await push('', {})

    expect(spawnSync).not.toHaveBeenCalled()
  })
})

// The real reportPushToSite(), called by recordSuccess() after a real push.
class ReportingPush extends PushCommand {
  async run(): Promise<void> {}

  async testReport(post: ReturnType<typeof vi.fn>) {
    // Seeds the client the `wp` getter would otherwise build from real credentials.
    Object.assign(this, {wpClient: {post}})
    await this.reportPushToSite()
  }
}

describe('PushCommand.reportPushToSite()', () => {
  it('reports the finished push to the plugin under the command id', async () => {
    const post = vi.fn().mockResolvedValue({})
    const command = new ReportingPush([], {} as never)
    command.id = 'acf:push'

    await command.testReport(post)

    expect(post).toHaveBeenCalledWith('loopress/v1/pushes', {resource: 'acf:push'}, {timeoutMs: 5000})
  })

  it('never fails the push when the plugin predates the push log', async () => {
    const command = new ReportingPush([], {} as never)
    command.id = 'acf:push'

    const failingRequest = vi.fn().mockRejectedValue(new Error('404'))
    await expect(command.testReport(failingRequest)).resolves.toBeUndefined()
  })

  describe('when the account fails to record', () => {
    it.each([[500], [undefined]])('stays silent on %s', async (statusCode) => {
      vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
      const warn = vi.spyOn(ux, 'warn').mockImplementation(() => {})
      vi.mocked(got.post).mockRejectedValueOnce(Object.assign(new Error('boom'), statusCode === undefined ? {} : {response: {statusCode}}))

      await new TestPush([], {} as never).testRecordDeployment('success')

      expect(warn).not.toHaveBeenCalled()
    })
  })
})
