import {describe, expect, it, vi} from 'vitest'

import Logs from '../../src/commands/logs.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {stubCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

const rotate = vi.hoisted(() => vi.fn())
vi.mock('../../src/adapters/wordpress/rotate-app-password.js', async (original) => ({...(await original<Record<string, unknown>>()), rotateAppPassword: rotate}))

class TestLogs extends Logs {
  setup(siteConfig: EnvironmentConfig) {
    this.siteConfig = siteConfig
    this.localConfig = {}
  }
}

// The site's clock, a day ahead of this machine's.
const now = Date.now() / 1000 + 86_400
const stamp = (secondsAgo: number) => `[${new Date((now - secondsAgo) * 1000).toUTCString().replace(/^\w+, (\d+) (\w+) /u, '$1-$2-').replace('GMT', 'UTC')}]`
const lines = [`${stamp(3600)} old`, `${stamp(60)} recent \u{1B}[31mred`]

const answer = (over: Record<string, unknown> = {}) => ({lines, now, source: 'php', sources: [{id: 'php', path: '/x', size: 100}], ...over})

function make(argv: string[], response: unknown, pushes?: unknown) {
  const cmd = new TestLogs(argv, fakeOclifConfig)
  cmd.setup(makeEnv('local', 'http://localhost'))
  const logs = silenceLogs(cmd)
  const stderr = vi.spyOn(cmd, 'logToStderr').mockImplementation(() => {})
  const get = vi.fn(async (path: string) => (path === 'loopress/v1/pushes' ? (pushes ?? {entries: []}) : response))
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get}
  stubCapabilities(cmd)
  return {cmd, get, logs, stderr}
}

describe('logs', () => {
  it('counts a duration from the clock of the site, and prints no escape sequence', async () => {
    const {cmd, logs} = make(['--since', '10m'], answer())

    const result = await cmd.run()

    expect(result.lines).toEqual([`${stamp(60)} recent red`])
    expect(result.notes).toEqual([])
    expect(logs.log).toHaveBeenCalledWith(`${stamp(60)} recent red`)
  })

  it('rotates no application password, as it only reads', async () => {
    const {cmd} = make([], answer())

    vi.stubEnv('CI', '')
    cmd.setup(makeEnv('local', 'http://localhost', 'user:pass', '2020-01-01T00:00:00.000Z'))
    await (cmd as unknown as {maybeAutoRotate: () => Promise<void>}).maybeAutoRotate()

    expect(rotate).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })

  it('reads since the last push recorded on the site', async () => {
    const pushed = new Date((now - 600) * 1000).toISOString()
    const {cmd} = make(['--since', 'push'], answer(), {entries: [{at: pushed}]})

    expect((await cmd.run()).lines).toHaveLength(1)
  })

  it('refuses since push when nothing was pushed', async () => {
    const {cmd} = make(['--since', 'push'], answer())

    await expect(cmd.run()).rejects.toThrow('No push is recorded')
  })

  it('says when the period goes further back than the lines read', async () => {
    const {cmd, stderr} = make(['--since', '7d'], answer({sources: [{id: 'php', path: '/x', size: 1_000_000}]}))

    const result = await cmd.run()

    expect(result.notes[0]).toContain('only the last 512 KB')
    expect(stderr).toHaveBeenCalledWith(result.notes[0])
  })

  it('does not take another log for the PHP log', async () => {
    const {cmd} = make([], answer({source: 'profile', sources: [{id: 'profile', path: '/p', size: 1}]}))

    const result = await cmd.run()

    expect(result).toMatchObject({lines: [], source: null})
    expect(result.notes[0]).toContain('No readable PHP log')
    expect(result.notes[0]).toContain('WP_DEBUG_LOG')
  })

  it('reads debug.log under the php source when both are one file', async () => {
    const {cmd} = make(['--source', 'debug'], answer({debugLogSource: 'php', sources: [{id: 'php', path: '/var/log/site-errors.log', size: 1}]}))

    expect((await cmd.run()).lines).toHaveLength(2)
  })

  it('refuses a plugin too old to send its clock', async () => {
    const {cmd} = make([], answer({now: undefined}))

    await expect(cmd.run()).rejects.toThrow('too old')
  })
})
