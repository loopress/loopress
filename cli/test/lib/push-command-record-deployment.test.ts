import {ux} from '@oclif/core'
import {spawnSync} from 'cross-spawn'
import got from 'got'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {authManager} from '../../src/config/auth.manager.js'
import {API_URL} from '../../src/lib/api-client.js'
import {PushCommand} from '../../src/lib/push-command.js'

vi.mock('cross-spawn', () => ({spawnSync: vi.fn()}))
vi.mock('../../src/lib/executable.js', () => ({findExecutable: () => '/usr/bin/git'}))
vi.mock('got', () => ({default: {post: vi.fn()}}))

// The real recordDeployment(), which push-command.test.ts stubs out on its TestPush.
class TestPush extends PushCommand {
  async run(): Promise<void> {}

  async testRecordDeployment(status: 'failure' | 'success') {
    this.siteConfig = {addedAt: '2024-01-01', name: 'production', type: 'production', url: 'https://acme.com'}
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

  describe('when the account has no environment for the URL', () => {
    it('warns with the link hint on a 404', async () => {
      vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
      const warn = vi.spyOn(ux, 'warn').mockImplementation(() => {})
      vi.mocked(got.post).mockRejectedValueOnce(Object.assign(new Error('Not Found'), {response: {statusCode: 404}}))

      await new TestPush([], {} as never).testRecordDeployment('success')

      expect(warn).toHaveBeenCalledOnce()
      expect(warn.mock.calls[0]?.[0]).toContain('no environment matches https://acme.com')
      expect(warn.mock.calls[0]?.[0]).toContain('lps project link')
    })

    it.each([[500], [undefined]])('stays silent on %s', async (statusCode) => {
      vi.stubEnv('LOOPRESS_TOKEN', 'env-token')
      const warn = vi.spyOn(ux, 'warn').mockImplementation(() => {})
      vi.mocked(got.post).mockRejectedValueOnce(Object.assign(new Error('boom'), statusCode === undefined ? {} : {response: {statusCode}}))

      await new TestPush([], {} as never).testRecordDeployment('success')

      expect(warn).not.toHaveBeenCalled()
    })
  })
})
