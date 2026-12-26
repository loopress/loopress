import {createServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http'
import {type AddressInfo} from 'node:net'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import Measure from '../../src/commands/measure.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

const rotate = vi.hoisted(() => vi.fn())
vi.mock('../../src/adapters/wordpress/rotate-app-password.js', async (original) => ({...(await original<Record<string, unknown>>()), rotateAppPassword: rotate}))

class TestMeasure extends Measure {
  setup(siteConfig: EnvironmentConfig) {
    this.siteConfig = siteConfig
    this.localConfig = {}
  }
}

const servers: Server[] = []

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<{paths: string[]; url: string}> {
  const paths: string[] = []
  const server = createServer((request, response) => {
    paths.push(`${request.method} ${request.url}`)
    handler(request, response)
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  return {paths, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`}
}

function make(url: string, argv: string[]) {
  const cmd = new TestMeasure(argv, fakeOclifConfig)
  cmd.setup(makeEnv('local', url))
  return {cmd, logs: silenceLogs(cmd)}
}

beforeEach(() => {
  process.exitCode = undefined
})

afterEach(() => {
  process.exitCode = undefined
  for (const server of servers) server.close()
  servers.length = 0
})

describe('measure', () => {
  it('sends --count GET requests and reads the queries', async () => {
    const site = await listen((_request, response) => {
      response.setHeader('Server-Timing', 'wp;dur=20.0;desc="request, 7 queries, 8.0MB peak"')
      response.end('[]')
    })

    const {cmd} = make(site.url, ['/loopress-api/v1/catalog', '--count', '3'])
    const result = await cmd.run()

    expect(site.paths).toEqual(Array.from({length: 3}, () => 'GET /wp-json/loopress-api/v1/catalog'))
    expect(result).toMatchObject({ok: true, summary: {measured: 2, queries: {median: 7}, source: 'server'}})
    expect(process.exitCode).toBeUndefined()
  })

  it('does not follow a redirect to another host', async () => {
    const other = await listen((_request, response) => {
      response.end('[]')
    })
    const site = await listen((_request, response) => {
      response.writeHead(302, {Location: `${other.url.replace('//', '//user:p@ssword@')}/wp-json/x?sig=s3cret#frag`})
      response.end()
    })

    const {cmd} = make(site.url, ['/x'])
    const result = await cmd.run()

    expect(other.paths).toEqual([])
    expect(site.paths).toHaveLength(1)
    expect(result).toMatchObject({location: `${other.url}/wp-json/x`, ok: false})
    expect(process.exitCode).toBe(1)
  })

  it('shows a 500, stops there and exits 1, without retrying', async () => {
    const site = await listen((_request, response) => {
      response.writeHead(500)
      response.end('boom')
    })

    const {cmd, logs} = make(site.url, ['/x'])
    await cmd.run()

    expect(site.paths).toHaveLength(1)
    expect(logs.log.mock.calls.flat().join('\n')).toContain('Status 500')
    expect(logs.log.mock.calls.flat().join('\n')).toContain('No Server-Timing header')
    expect(process.exitCode).toBe(1)
  })

  it('keeps the query out of the error of a failed request', async () => {
    const site = await listen((request) => {
      request.socket.end('not HTTP\r\n\r\n')
    })

    const error = await make(site.url, ['/x?token=s3cret']).cmd.run().catch((error_: unknown) => error_)

    expect(site.paths).toEqual(['GET /wp-json/x?token=s3cret'])
    expect((error as Error).message).toContain('/wp-json/x')
    expect((error as Error).message).not.toContain('s3cret')
  })

  it('says the query counts are partial when one answer has no header', async () => {
    let calls = 0
    const site = await listen((_request, response) => {
      calls += 1
      if (calls < 3) response.setHeader('Server-Timing', 'wp;dur=20.0;desc="request, 7 queries, 8.0MB peak"')
      response.end('[]')
    })

    const {cmd, logs} = make(site.url, ['/x', '--count', '3'])
    await cmd.run()

    const output = logs.log.mock.calls.flat().join('\n')
    expect(output).toContain('Some answers had no Server-Timing header')
    expect(output).not.toContain('so no query count')
  })

  it('rotates no application password, as it only reads', async () => {
    const {cmd} = make('http://localhost', ['/x'])

    vi.stubEnv('CI', '')
    cmd.setup(makeEnv('local', 'http://localhost', 'user:pass', '2020-01-01T00:00:00.000Z'))
    await (cmd as unknown as {maybeAutoRotate: () => Promise<void>}).maybeAutoRotate()

    expect(rotate).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })

  it('sends nothing for a full URL', async () => {
    const site = await listen((_request, response) => {
      response.end('[]')
    })

    await expect(make(site.url, [`${site.url}/wp-json/x`]).cmd.run()).rejects.toThrow('Cannot measure')
    expect(site.paths).toEqual([])
  })
})
