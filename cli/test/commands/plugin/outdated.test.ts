import {beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Outdated from '../../../src/commands/plugin/outdated.js'
import {versionJump} from '../../../src/utils/version.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'

const {gotFn, spinnerLabels} = vi.hoisted(() => ({gotFn: vi.fn(), spinnerLabels: [] as string[]}))

vi.mock('got', () => ({default: gotFn}))
vi.mock('../../../src/render/spinner.js', () => ({
  async withSpinner<T>(label: string, work: () => Promise<T>): Promise<T> {
    spinnerLabels.push(label)
    return work()
  },
}))

// slug -> a version, 'closed' (removed from WordPress.org) or 'down' (request fails); missing: not listed.
function mockAnswers(answers: Record<string, string>) {
  gotFn.mockImplementation((_url: string, opts: {searchParams: Record<string, string>}) => ({
    async json() {
      const answer = answers[opts.searchParams['request[slug]'] ?? '']
      if (answer === 'down') throw new Error('network down')
      if (answer === 'closed') return {error: 'closed'}
      return answer ? {version: answer} : {error: 'Plugin not found.'}
    },
  }))
}

// slug -> WordPress.org answer; a missing slug behaves like an unknown plugin.
function mockWporg(versions: Record<string, string>) {
  gotFn.mockImplementation((_url: string, opts: {searchParams: Record<string, string>}) => ({
    async json() {
      const version = versions[opts.searchParams['request[slug]'] ?? '']
      return version ? {version} : {error: 'Plugin not found.'}
    },
  }))
}

function make(config: LoopressLocalConfig) {
  const cmd = new Outdated([], fakeOclifConfig)
  ;(cmd as unknown as {localConfig: LoopressLocalConfig}).localConfig = config
  const logs = silenceLogs(cmd)
  return {cmd, logs}
}

describe('plugin outdated', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.exitCode = undefined
    spinnerLabels.length = 0
  })

  it('prints an aligned table, both summaries, and exits 1', async () => {
    mockAnswers({akismet: '5.3.3', closedone: 'closed', down: 'down', woocommerce: '10.1.0'})
    const {cmd, logs} = make({plugins: {akismet: '5.3.3', closedone: '1.0.0', down: '2.0.0', premium: '1.2.3', woocommerce: '9.4.2'}})
    vi.spyOn(cmd, 'exit').mockImplementation((() => {
      throw new Error('exit')
    }))

    await expect(cmd.run()).rejects.toThrow('exit')

    expect(spinnerLabels).toEqual(['Checking plugins'])
    expect(logs.log.mock.calls).toEqual([
      ['PLUGIN       CURRENT  LATEST  JUMP'],
      ['akismet      5.3.3    5.3.3   -'],
      ['closedone    1.0.0    -       closed'],
      ['down         2.0.0    -       error'],
      ['premium      1.2.3    -       unknown'],
      ['woocommerce  9.4.2    10.1.0  major'],
      ['\n1 plugin(s) behind WordPress.org.'],
      ['\n2 plugin(s) closed on WordPress.org or could not be checked.'],
    ])
  })

  it('says everything is up to date only when nothing is behind or failed', async () => {
    mockAnswers({akismet: '5.3.3'})
    const {cmd, logs} = make({plugins: {akismet: '5.3.3'}})
    const exit = vi.spyOn(cmd, 'exit')

    await cmd.run()

    expect(logs.log.mock.calls).toEqual([['PLUGIN   CURRENT  LATEST  JUMP'], ['akismet  5.3.3    5.3.3   -'], ['\nAll plugins are up to date.']])
    expect(exit).not.toHaveBeenCalled()
    expect(process.exitCode).toBeUndefined()
  })

  it('exits 1 on a closed plugin alone, without the outdated summary', async () => {
    mockAnswers({gone: 'closed'})
    const {cmd, logs} = make({plugins: {gone: '1.0.0'}})
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)

    const result = await cmd.run()

    expect(result).toEqual({outdated: 0, plugins: [{current: '1.0.0', jump: null, latest: null, slug: 'gone', status: 'closed'}]})
    expect(logs.log).toHaveBeenLastCalledWith('\n1 plugin(s) closed on WordPress.org or could not be checked.')
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('behind'))
    expect(process.exitCode).toBe(1)
  })

  it('gives only the outdated summary when nothing failed', async () => {
    mockAnswers({akismet: '5.3.4'})
    const {cmd, logs} = make({plugins: {akismet: '5.3.3'}})
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)

    await cmd.run()

    expect(logs.log).toHaveBeenLastCalledWith('\n1 plugin(s) behind WordPress.org.')
    expect(process.exitCode).toBe(1)
  })

  it('says so when loopress.json has no plugins', async () => {
    const {cmd, logs} = make({})
    await cmd.run()
    expect(logs.log.mock.calls).toEqual([['No plugins in loopress.json.']])
  })

  it('reads a pin it cannot order, or a "latest" pin of an unlisted plugin, as unknown', async () => {
    mockAnswers({odd: '1.0.0'})
    const {cmd} = make({plugins: {missing: 'latest', odd: 'dev-main'}})

    const result = await cmd.run()

    expect(result.plugins).toEqual([
      {current: 'latest', jump: null, latest: null, slug: 'missing', status: 'unknown'},
      {current: 'dev-main', jump: null, latest: '1.0.0', slug: 'odd', status: 'unknown'},
    ])
  })

  it('reports nothing and makes no request without plugins', async () => {
    const {cmd} = make({})
    expect(await cmd.run()).toEqual({outdated: 0, plugins: []})
    expect(gotFn).not.toHaveBeenCalled()
  })

  it('is clean when every plugin is up to date', async () => {
    mockWporg({akismet: '5.3.3', woocommerce: '9.4.2'})
    const {cmd} = make({plugins: {akismet: '5.3.3', woocommerce: {active: false, version: 'latest'}}})
    const result = await cmd.run()
    expect(result.outdated).toBe(0)
    expect(result.plugins.map((p) => p.status)).toEqual(['current', 'current'])
  })

  it('classifies major, minor and patch jumps and exits 1', async () => {
    mockWporg({a: '2.0.0', b: '1.3.0', c: '1.0.5'})
    const {cmd} = make({plugins: {a: '1.9.9', b: '1.2.0', c: '1.0.1'}})
    const exit = vi.spyOn(cmd, 'exit').mockImplementation((() => {
      throw new Error('exit')
    }))
    await expect(cmd.run()).rejects.toThrow('exit')
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('returns the jumps and sets the exit code under --json', async () => {
    mockWporg({a: '2.0.0', b: '1.3.0', c: '1.0.5'})
    const {cmd} = make({plugins: {a: '1.9.9', b: '1.2.0', c: '1.0.1'}})
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)
    const result = await cmd.run()
    expect(result.plugins.map((p) => p.jump)).toEqual(['major', 'minor', 'patch'])
    expect(result.outdated).toBe(3)
    expect(process.exitCode).toBe(1)
  })

  it('lists plugins missing from WordPress.org as unknown without failing', async () => {
    mockWporg({})
    const {cmd} = make({plugins: {'acf-pro': '6.0.0'}})
    const result = await cmd.run()
    expect(result.plugins).toEqual([{current: '6.0.0', jump: null, latest: null, slug: 'acf-pro', status: 'unknown'}])
    expect(result.outdated).toBe(0)
    expect(process.exitCode).toBeUndefined()
  })
})

describe('outdated with a closed plugin', () => {
  it('reports closed and exits 1', async () => {
    gotFn.mockImplementation(() => ({
      async json() {
        return {error: 'closed'}
      },
    }))
    const {cmd} = make({plugins: {gone: '1.0.0'}})
    vi.spyOn(cmd, 'exit').mockImplementation((() => {
      throw new Error('exit')
    }))
    await expect(cmd.run()).rejects.toThrow('exit')
  })
})

describe('outdated when WordPress.org fails', () => {
  it('reports an error and exits 1', async () => {
    gotFn.mockImplementation(() => ({
      async json() {
        throw new Error('network down')
      },
    }))
    const {cmd} = make({plugins: {akismet: '5.0.0'}})
    vi.spyOn(cmd, 'exit').mockImplementation((() => {
      throw new Error('exit')
    }))
    await expect(cmd.run()).rejects.toThrow('exit')
  })
})

describe('versionJump', () => {
  it('returns null when not behind', () => {
    expect(versionJump('2.0.0', '2.0.0')).toBeNull()
    expect(versionJump('3.0.0', '2.0.0')).toBeNull()
    expect(versionJump('latest', '2.0.0')).toBeNull()
  })
})

describe('plugin outdated without a configured environment', () => {
  it('opts out of the environment requirement, like validate', () => {
    expect(Outdated.optionalEnvironment).toBe(true)
  })
})
