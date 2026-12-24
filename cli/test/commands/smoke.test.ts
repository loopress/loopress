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
      const {origin, pathname} = new URL(target)
      const reply = replies[pathname === '/' ? origin : origin + pathname] ?? {status: 200}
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

  it.each([
    {message: 'HTTP 500', ok: false, plain: 500},
    {message: expect.stringContaining('may come from a cache'), ok: true, plain: 200},
    {message: undefined, ok: true, plain: 403},
  ])('asks for the page itself when the cache-busting query gets a 403 ($plain)', async ({message, ok, plain}) => {
    const {cmd} = make({}, {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => new Response('', {status: url.includes('lps_smoke') ? 403 : plain})),
    )

    const result = await cmd.run()

    expect(result.checks[0]).toMatchObject({ok, status: plain})
    expect(result.checks[0]?.message).toEqual(message)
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

describe('judgeResponse messages', () => {
  it('names the status and the critical error page exactly', () => {
    expect(judgeResponse(500, '')).toBe('HTTP 500')
    expect(judgeResponse(499, '')).toBeUndefined()
    expect(judgeResponse(200, 'There has been a critical error on this site.')).toBe('WordPress critical error page (HTTP 200)')
    expect(judgeResponse(404, 'THERE HAS BEEN A CRITICAL ERROR ON THIS WEBSITE')).toBe('WordPress critical error page (HTTP 404)')
    expect(judgeResponse(200, 'There has been a critical error elsewhere')).toBeUndefined()
  })
})

describe('smoke report', () => {
  afterEach(() => {
    process.exitCode = undefined
  })

  it('prints one line per URL, each page once, then the hook check and the verdict', async () => {
    const {cmd, logs} = make(
      {'https://acme.test/a/': {status: 500}, 'https://acme.test/b/': {status: 404}},
      {hooks: [{error: 'syntax', filename: 'x'}], pages: [{link: 'https://acme.test/a/'}, {link: 'https://acme.test/a/'}, {link: 'https://acme.test/b/'}, {link: ''}]},
    )
    const result = await cmd.run()
    expect(logs.log.mock.calls.map(([line]) => line)).toEqual([
      '✓ https://acme.test 200',
      '✗ https://acme.test/a/ 500  HTTP 500',
      '✓ https://acme.test/b/ 404',
      '✗ hooks  hooks/x.php: syntax',
      '',
      '2 checks failed.',
    ])
    expect(result).toMatchObject({environment: 'local', ok: false, url: 'https://acme.test'})
    expect(process.exitCode).toBe(1)
  })

  it('says every URL answered when all is well', async () => {
    const {cmd, logs} = make({}, {})
    const result = await cmd.run()
    expect(logs.log.mock.calls.map(([line]) => line)).toEqual(['✓ https://acme.test 200', '✓ hooks', '', '1 URL answered, no hook error.'])
    expect(result.ok).toBe(true)
    expect(process.exitCode).toBeUndefined()
  })

  it('reports an unreachable URL by its error, and a hook runtime error by its text', async () => {
    const {cmd, logs} = make({}, {hooks: [{filename: 'y', runtimeError: {at: 't', message: 'm', method: 'run', type: 'action'}}]})
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const result = await cmd.run()
    expect(result.checks[0]).toEqual({message: 'offline', ok: false, target: 'https://acme.test'})
    expect(logs.log).toHaveBeenCalledWith('✗ https://acme.test  offline')
    expect(result.checks[1]).toEqual({message: 'hooks/y.php: run() threw while running as an action, last at t: m', ok: false, target: 'hooks'})
  })

  describe('when the site does not answer as expected', () => {
    const httpError = (statusCode: number) => new Error(`Request failed (${statusCode}).`, {cause: {response: {statusCode}}})

    function failing(cmd: Smoke, errors: {hooks?: Error; pages?: Error}, hooks: unknown = []) {
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {
        get: vi.fn(async (path: string) => {
          if (path.includes('hook')) {
            if (errors.hooks) throw errors.hooks
            return hooks
          }

          if (errors.pages) throw errors.pages
          return []
        }),
      }
    }

    it('passes the hooks on Loopress Light, which has none', async () => {
      const {cmd} = make({}, {})
      failing(cmd, {hooks: httpError(404)})

      const result = await cmd.run()

      expect(result.checks.at(-1)).toEqual({ok: true, target: 'hooks'})
      expect(result.ok).toBe(true)
    })

    it('fails the hooks check with the error when they cannot be read', async () => {
      const {cmd} = make({}, {})
      failing(cmd, {hooks: httpError(500)})

      const result = await cmd.run()

      expect(result.checks.at(-1)).toEqual({message: 'Request failed (500).', ok: false, target: 'hooks'})
      expect(process.exitCode).toBe(1)
    })

    it('passes the hooks when the plugin answers something other than a list', async () => {
      const {cmd} = make({}, {})
      failing(cmd, {}, {unexpected: true})

      const result = await cmd.run()

      expect(result.checks.at(-1)).toEqual({ok: true, target: 'hooks'})
    })

    it.each([404, 403])('checks the home page alone when the pages cannot be listed (%i)', async (statusCode) => {
      const {cmd} = make({}, {})
      failing(cmd, {pages: httpError(statusCode)})

      const result = await cmd.run()

      expect(result.checks.map((check) => check.target)).toEqual(['https://acme.test', 'hooks'])
    })

    it('stops on any other error listing the pages', async () => {
      const {cmd} = make({}, {})
      failing(cmd, {pages: httpError(500)})

      await expect(cmd.run()).rejects.toThrow('Request failed (500).')
    })

    it('reports a request that got no answer without a status, and bounds each request with a timeout', async () => {
      const {cmd, logs} = make({}, {})
      const fetchMock = vi.fn(async () => {
        throw new Error('connect ECONNREFUSED')
      })
      vi.stubGlobal('fetch', fetchMock)

      await cmd.run()

      expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/acme\.test\/\?lps_smoke=\d+$/u), {
        headers: {'Cache-Control': 'no-cache'},
        signal: expect.any(AbortSignal),
      })
      expect(logs.log.mock.calls.map((call) => call[0])).toEqual(['✗ https://acme.test  connect ECONNREFUSED', '✓ hooks', '', '1 check failed.'])
    })
  })

  it('lists every broken hook on its own line, and prints nothing under --json', async () => {
    const {cmd, logs} = make({}, {hooks: [{error: 'one', filename: 'a'}, {error: 'two', filename: 'b'}]})
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)

    const result = await cmd.run()

    expect(result.checks.at(-1)).toEqual({message: 'hooks/a.php: one\n  hooks/b.php: two', ok: false, target: 'hooks'})
    expect(logs.log).not.toHaveBeenCalled()
  })
})
