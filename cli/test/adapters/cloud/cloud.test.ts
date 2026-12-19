import {createServer, type Server} from 'node:http'
import {type AddressInfo} from 'node:net'
import {afterEach, describe, expect, it, vi} from 'vitest'

import type * as Cloud from '../../../src/adapters/cloud/cloud.js'

// The facade against a real network, no mock of got: what `lps push` and `lps diff` go through
// when the cloud cannot be reached or never answers.
async function loadFacade(apiUrl: string): Promise<typeof Cloud> {
  vi.resetModules()
  vi.stubEnv('LPS_API_URL', apiUrl)
  vi.stubEnv('LOOPRESS_ACCOUNT_TOKEN', 'token')
  const {resetCloudBudget} = await import('../../../src/adapters/cloud/cloud-budget.js')
  resetCloudBudget()
  return import('../../../src/adapters/cloud/cloud.js')
}

describe('sendCloudReport', () => {
  let server: Server | undefined

  afterEach(async () => {
    vi.unstubAllEnvs()
    await new Promise((resolve) => {
      if (server) server.close(resolve)
      else resolve(undefined)
    })
    server = undefined
  })

  it('resolves without throwing when no API is reachable', async () => {
    // Port 9 (discard): nothing listens on it, the connection is refused.
    const {sendCloudReport} = await loadFacade('http://127.0.0.1:9')
    await expect(sendCloudReport({body: () => ({}), path: '/deployments', environment: {apiEnvironmentId: 'e1', url: 'https://example.test'}})).resolves.toBeUndefined()
  })

  it('gives up within the cloud budget when the API never answers', async () => {
    server = createServer(() => {
      // Never answers.
    })
    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', resolve)
    })
    const {port} = server.address() as AddressInfo
    const {sendCloudReport} = await loadFacade(`http://127.0.0.1:${port}`)
    const {CLOUD_BUDGET_MS} = await import('../../../src/adapters/cloud/cloud-budget.js')

    const start = Date.now()
    await sendCloudReport({body: () => ({}), path: '/drift-reports', environment: {apiEnvironmentId: 'e1', url: 'https://example.test'}})
    expect(Date.now() - start).toBeLessThan(CLOUD_BUDGET_MS + 1000)
  }, 10_000)

  it('sends nothing, builds nothing and hints once for an environment not linked to Loopress', async () => {
    let hits = 0
    server = createServer((_request, response) => {
      hits++
      response.end('{}')
    })
    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', resolve)
    })
    const {port} = server.address() as AddressInfo
    const {sendCloudReport} = await loadFacade(`http://127.0.0.1:${port}`)
    const {ux} = await import('@oclif/core')
    const warn = vi.spyOn(ux, 'warn').mockImplementation(() => {})
    const body = vi.fn(() => ({}))
    const environment = {url: 'https://example.test'}

    await sendCloudReport({body, environment, path: '/deployments'})
    await sendCloudReport({body, environment, path: '/drift-reports'})

    expect(hits).toBe(0)
    expect(body).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('nothing was sent'))
  })

  it('sends the report of a linked environment', async () => {
    const bodies: string[] = []
    server = createServer((request, response) => {
      let data = ''
      request.on('data', (chunk) => {
        data += String(chunk)
      })
      request.on('end', () => {
        bodies.push(`${request.url} ${data}`)
        response.end('{}')
      })
    })
    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', resolve)
    })
    const {port} = server.address() as AddressInfo
    const {sendCloudReport} = await loadFacade(`http://127.0.0.1:${port}`)

    await sendCloudReport({body: () => ({url: 'https://example.test'}), environment: {apiEnvironmentId: 'e1', url: 'https://example.test'}, path: '/deployments'})

    expect(bodies).toEqual(['/deployments {"url":"https://example.test"}'])
  })

  it('builds nothing without a token', async () => {
    vi.resetModules()
    vi.stubEnv('LOOPRESS_ACCOUNT_TOKEN', '')
    vi.stubEnv('LOOPRESS_TOKEN', '')
    const {authManager} = await import('../../../src/config/auth.manager.js')
    vi.spyOn(authManager, 'getAuth').mockReturnValue(null)
    const {sendCloudReport} = await import('../../../src/adapters/cloud/cloud.js')
    const body = vi.fn(() => ({}))
    await sendCloudReport({body, path: '/deployments', environment: {apiEnvironmentId: 'e1', url: 'https://example.test'}})
    expect(body).not.toHaveBeenCalled()
  })
})
