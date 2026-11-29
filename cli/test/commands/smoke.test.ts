import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import Smoke, {judgeResponse} from '../../src/commands/smoke.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

class TestSmoke extends Smoke {
  setup(siteConfig: EnvironmentConfig) {
    this.siteConfig = siteConfig
    this.localConfig = {}
  }
}

type Reply = {body?: string; status: number}

function make(replies: Record<string, Reply>, remote: {hooks?: unknown; pages?: unknown}) {
  const cmd = new TestSmoke([], fakeOclifConfig)
  cmd.setup(makeEnv('local', 'https://acme.test'))
  const logs = silenceLogs(cmd)
  const get = vi.fn(async (path: string) => {
    if (path.includes('hook')) return remote.hooks ?? []
    return remote.pages ?? []
  })
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (target: string) => {
      const reply = replies[target] ?? {status: 200}
      return {status: reply.status, text: async () => reply.body ?? 'ok'}
    }),
  )
  return {cmd, logs}
}

describe('judgeResponse', () => {
  it('fails on a 5xx, passes a 404 and a 403', () => {
    expect(judgeResponse(500, '')).toBeDefined()
    expect(judgeResponse(503, '')).toBeDefined()
    expect(judgeResponse(404, 'Not found')).toBeUndefined()
    expect(judgeResponse(403, '')).toBeUndefined()
    expect(judgeResponse(200, 'fine')).toBeUndefined()
  })

  it('fails on the critical error page even when it answers 200', () => {
    expect(judgeResponse(200, '<p>There has been a critical error on this website.</p>')).toContain('critical error')
  })
})

describe('smoke', () => {
  beforeEach(() => {
    process.exitCode = undefined
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    process.exitCode = undefined
  })

  it('passes when the home page and every page answer and no hook failed', async () => {
    const {cmd} = make({}, {pages: [{link: 'https://acme.test/about/'}, {link: 'https://acme.test/gone/'}]})

    const result = await cmd.run()

    expect(result.ok).toBe(true)
    expect(result.checks.map((check) => check.target)).toEqual(['https://acme.test', 'https://acme.test/about/', 'https://acme.test/gone/', 'hooks'])
    expect(process.exitCode).toBeUndefined()
  })

  it('passes a page that answers 404', async () => {
    const {cmd} = make({'https://acme.test/draft/': {status: 404}}, {pages: [{link: 'https://acme.test/draft/'}]})

    expect((await cmd.run()).ok).toBe(true)
  })

  it('fails on a 5xx page and exits 1', async () => {
    const {cmd} = make({'https://acme.test/about/': {status: 500}}, {pages: [{link: 'https://acme.test/about/'}]})

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(result.checks.find((check) => check.target.endsWith('/about/'))?.message).toBe('HTTP 500')
    expect(process.exitCode).toBe(1)
  })

  it('fails on the critical error page of the home page', async () => {
    const {cmd} = make({'https://acme.test': {body: 'There has been a critical error on this website.', status: 200}}, {})

    expect((await cmd.run()).ok).toBe(false)
  })

  it('fails when a hook has a runtime error', async () => {
    const runtimeError = {at: '2026-11-29 10:00:00', message: 'boom', method: 'Foo::run', type: 'action'}
    const {cmd} = make({}, {hooks: [{filename: 'foo', runtimeError}]})

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(result.checks.at(-1)?.message).toContain('hooks/foo.php: Foo::run() threw while running as an action')
  })
})
