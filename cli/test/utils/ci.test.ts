import {createRequire} from 'node:module'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const require = createRequire(import.meta.url)

// Every other test stubs src/utils/ci.js: this one runs the real detection, the only thing that
// lets `--yes` write to a production environment. `ci-info` reads the environment once, when Node
// loads it, so each case loads the real one again.
async function detect(env: Record<string, string>): Promise<{isCi: boolean; isKnownCiProvider: boolean}> {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  // Node keeps ci-info in its own cache, which vi.resetModules() does not clear.
  Reflect.deleteProperty(require.cache, require.resolve('ci-info'))
  const ciInfo: unknown = require('ci-info')
  vi.resetModules()
  vi.doMock('ci-info', () => ({default: ciInfo}))
  const ci = await import('../../src/utils/ci.js')
  return {isCi: ci.isCi(), isKnownCiProvider: ci.isKnownCiProvider()}
}

describe('CI detection', () => {
  // This very test may run in any CI: ci-info must see none of its variables.
  beforeEach(() => {
    for (const name of Object.keys(process.env)) vi.stubEnv(name, '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.doUnmock('ci-info')
    vi.resetModules()
  })

  it('knows no provider in a plain shell', async () => {
    expect(await detect({})).toEqual({isCi: false, isKnownCiProvider: false})
  })

  it('does not take a bare CI=true for a provider', async () => {
    expect(await detect({CI: 'true'})).toEqual({isCi: true, isKnownCiProvider: false})
  })

  it.each([
    ['GitHub Actions', {CI: 'true', GITHUB_ACTIONS: 'true'}],
    ['GitLab CI', {CI: 'true', GITLAB_CI: 'true'}],
    ['CircleCI', {CI: 'true', CIRCLECI: 'true'}],
  ])('recognizes %s', async (_name, env) => {
    expect(await detect(env)).toEqual({isCi: true, isKnownCiProvider: true})
  })
})
