import {describe, expect, it, vi} from 'vitest'

import Performance from '../../src/commands/performance.js'
import {type PerformanceResponse} from '../../src/core/site-performance.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {stubCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

class TestPerformance extends Performance {
  setup(siteConfig: EnvironmentConfig, localConfig: Performance['localConfig'] = {}) {
    this.siteConfig = siteConfig
    this.localConfig = localConfig
  }
}

const total = {count: 2, failed: 0, interrupted: 0, maxMs: 700, queries: 40, slow: 2, totalMs: 1200}

const answer = (over: Partial<PerformanceResponse> = {}): PerformanceResponse => ({
  code: [{...total, file: 'api/shop/catalog.php', key: 'route Catalog::get', line: 12}, {...total, file: 'hooks/cart.php', key: 'filter cart.php::total', line: null}],
  endpoints: Array.from({length: 7}, (_, i) => ({...total, key: `rest GET /e${i}\u{1B}[31m`})),
  errors: [{count: 3, file: 'api/catalog.php', label: null, last: null, line: 4, type: 'TypeError'}],
  hidden: 0,
  hosts: [],
  now: 2_000_000_000,
  periods: {sampled: null, slow: {from: 0, to: 1000}},
  profiling: true,
  queries: [{caller: 'require > {closure:loopress/api/catalog.php:9}', count: 20, endpoint: 'rest GET /e0', ms: 0, query: 'SELECT ?', requests: 2, timed: 0}],
  sampleRate: 0.25,
  since: null,
  threshold: 500,
  traffic: [],
  ...over,
})

function make(argv: string[], response: PerformanceResponse, {localConfig = {}, pushes = []}: {localConfig?: Performance['localConfig']; pushes?: unknown[]} = {}) {
  const cmd = new TestPerformance(argv, fakeOclifConfig)
  cmd.setup(makeEnv('local', 'http://localhost'), localConfig)
  const logs = silenceLogs(cmd)
  vi.spyOn(cmd, 'logToStderr').mockImplementation(() => {})
  const get = vi.fn(async (path: string) => (path === 'loopress/v1/pushes' ? {entries: pushes} : response))
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get}
  stubCapabilities(cmd)
  return {cmd, get, logs}
}

describe('performance', () => {
  it('gives the paths of the repo, from loopress.json, and no escape sequence', async () => {
    const {cmd} = make([], answer(), {localConfig: {rootDir: 'wp', routeDir: 'src/routes'}})

    const result = await cmd.run()

    expect(result.code.map(({file, key}) => [file, key])).toEqual([
      ['wp/src/routes/shop/catalog.php', 'route Catalog::get'],
      ['wp/hooks/cart.php', 'filter wp/hooks/cart.php::total'],
    ])
    expect(result.errors[0]?.file).toBe('wp/src/routes/catalog.php')
    expect(result.queries[0]?.caller).toBe('require > {closure:wp/src/routes/catalog.php:9}')
    expect(result.endpoints[0]?.key).toBe('rest GET /e0')
  })

  it('prints the five costliest rows with the file and line', async () => {
    const {cmd, logs} = make([], answer())

    const result = await cmd.run()

    const printed = logs.log.mock.calls.map(([line]) => line).join('\n')
    expect(printed).toContain('rest GET /e4:')
    expect(printed).not.toContain('rest GET /e5:')
    expect(printed).toContain('routes/shop/catalog.php:12')
    expect(result.endpoints).toHaveLength(7)
  })

  it('sends a duration as an age, for the site to count from its own clock', async () => {
    const {cmd, get} = make(['--since', '24h', '--endpoint', '/a b'], answer({since: 1_999_913_600}))

    const result = await cmd.run()

    expect(get).toHaveBeenCalledWith('loopress/v1/performance?since=86400s&endpoint=%2Fa+b')
    expect(result.since).toBe(new Date(1_999_913_600_000).toISOString())
  })

  it('sends a date and the last push in seconds', async () => {
    const dated = make(['--since', '2026-01-31'], answer())
    await dated.cmd.run()
    expect(dated.get).toHaveBeenCalledWith(`loopress/v1/performance?since=${Date.UTC(2026, 0, 31) / 1000}`)

    const pushed = make(['--since', 'push'], answer(), {pushes: [{at: '2026-02-01T00:00:00Z'}]})
    await pushed.cmd.run()
    expect(pushed.get).toHaveBeenCalledWith(`loopress/v1/performance?since=${Date.UTC(2026, 1, 1) / 1000}`)
  })

  it('says what to do next when profiling is off and there is no data', async () => {
    const {cmd} = make([], answer({endpoints: [], errors: [], profiling: false}))

    const {notes} = await cmd.run()

    expect(notes[0]).toContain('profiling is off')
    expect(notes[1]).toContain('No data')
  })
})
