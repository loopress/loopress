import {beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Update, {pickUpdate} from '../../../src/commands/plugin/update.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'

const {gotFn, spinnerLabels, writeLocalConfig} = vi.hoisted(() => ({gotFn: vi.fn(), spinnerLabels: [] as string[], writeLocalConfig: vi.fn()}))

vi.mock('got', () => ({default: gotFn}))
vi.mock('../../../src/render/spinner.js', () => ({
  async withSpinner<T>(label: string, work: () => Promise<T>): Promise<T> {
    spinnerLabels.push(label)
    return work()
  },
}))
vi.mock('../../../src/adapters/files/loopress-config.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  writeLocalConfig,
}))

// slug -> [latest, ...older releases]; a missing slug behaves like a plugin not on WordPress.org.
function mockWporg(releases: Record<string, string[]>) {
  gotFn.mockImplementation((_url: string, opts: {searchParams: Record<string, string>}) => ({
    async json() {
      const list = releases[opts.searchParams['request[slug]'] ?? '']
      if (!list) return {error: 'Plugin not found.'}
      const versions = opts.searchParams['request[fields][versions]']
        ? Object.fromEntries([...list, 'trunk'].map((v) => [v, `https://downloads.wordpress.org/${v}.zip`]))
        : undefined
      return {version: list[0], versions}
    },
  }))
}

function make(config: LoopressLocalConfig, argv: string[] = []) {
  const cmd = new Update(argv, fakeOclifConfig)
  ;(cmd as unknown as {localConfig: LoopressLocalConfig}).localConfig = config
  // init() is not run here: it is what sets dryRun from the flag.
  ;(cmd as unknown as {dryRun: boolean}).dryRun = argv.includes('--dry-run')
  silenceLogs(cmd)
  return cmd
}

function logged(config: LoopressLocalConfig, argv: string[] = []) {
  const cmd = make(config, argv)
  return {cmd, log: vi.mocked(cmd.log), warn: vi.mocked(cmd.warn)}
}

// WordPress.org answering `body` for every slug.
function mockInfo(body: Record<string, unknown>) {
  gotFn.mockImplementation(() => ({json: async () => body}))
}

describe('plugin update', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.exitCode = undefined
    spinnerLabels.length = 0
  })

  it('logs each change and where it was written, under the "Checking plugins" spinner', async () => {
    mockWporg({woocommerce: ['10.1.0']})
    const {cmd, log} = logged({plugins: {woocommerce: '9.4.2'}})
    await cmd.run()
    expect(spinnerLabels).toEqual(['Checking plugins'])
    expect(log.mock.calls).toEqual([
      ['woocommerce  9.4.2 -> 10.1.0  (major)'],
      ['\nUpdated 1 plugin(s) in loopress.json. Run `lps plugin push` to apply.'],
    ])
  })

  it('prefixes each change with [dry-run] and writes nothing under --dry-run', async () => {
    mockWporg({woocommerce: ['10.1.0']})
    const {cmd, log} = logged({plugins: {woocommerce: '9.4.2'}}, ['--dry-run'])
    await cmd.run()
    expect(log.mock.calls).toEqual([['[dry-run] woocommerce  9.4.2 -> 10.1.0  (major)']])
    expect(writeLocalConfig).not.toHaveBeenCalled()
  })

  it('says every plugin is current only when each one could be checked', async () => {
    mockWporg({akismet: ['5.3.3']})
    const current = logged({plugins: {akismet: '5.3.3', hello: 'latest'}})
    await current.cmd.run()
    expect(current.log.mock.calls).toEqual([['Every plugin is already at the newest version allowed.']])

    const unknown = logged({plugins: {akismet: '5.3.3', 'acf-pro': '6.0.0'}})
    await unknown.cmd.run()
    expect(unknown.log).not.toHaveBeenCalled()
    expect(writeLocalConfig).not.toHaveBeenCalled()
  })

  it('does not claim every plugin is current when WordPress.org could not be reached', async () => {
    gotFn.mockImplementation(() => ({
      async json() {
        throw new Error('network down')
      },
    }))
    const {cmd, log, warn} = logged({plugins: {akismet: '5.0.0', woocommerce: '9.4.2'}})
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)
    await cmd.run()
    expect(log).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('Could not check akismet, woocommerce (WordPress.org unreachable).')
  })

  it('exits with 1 outside --json when WordPress.org could not be reached', async () => {
    gotFn.mockImplementation(() => ({
      async json() {
        throw new Error('network down')
      },
    }))
    const {cmd} = logged({plugins: {akismet: '5.0.0'}})
    await expect(cmd.run()).rejects.toMatchObject({oclif: {exit: 1}})
    expect(process.exitCode).toBeUndefined()
  })

  it('says so and checks nothing when loopress.json has no plugins', async () => {
    const {cmd, log} = logged({})
    expect(await cmd.run()).toEqual({changes: [], skipped: []})
    expect(log.mock.calls).toEqual([['No plugins in loopress.json.']])
    expect(gotFn).not.toHaveBeenCalled()
  })

  it('asks WordPress.org for the release list only under a cap', async () => {
    mockWporg({akismet: ['5.3.4', '5.3.3']})
    await make({plugins: {akismet: '5.3.3'}}).run()
    expect(gotFn.mock.calls[0]?.[1]).toMatchObject({searchParams: {'request[slug]': 'akismet'}})
    expect((gotFn.mock.calls[0]?.[1] as {searchParams: Record<string, string>}).searchParams).not.toHaveProperty('request[fields][versions]')
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', {}],
    ['not an object', 'none'],
  ])('reports unknown under a cap when the release list is %s', async (_label, versions) => {
    mockInfo({version: '9.4.5', versions})
    const result = await make({plugins: {woocommerce: '9.4.2'}}, ['--patch']).run()
    expect(result).toEqual({changes: [], skipped: [{reason: 'unknown', slug: 'woocommerce', version: '9.4.2'}]})
  })

  it('rewrites every outdated pin to the latest release and keeps object pins', async () => {
    mockWporg({akismet: ['5.3.3'], woocommerce: ['10.1.0', '9.5.1', '9.4.3']})
    const cmd = make({plugins: {akismet: '5.3.3', hello: 'latest', woocommerce: {active: false, version: '9.4.2'}}})
    const result = await cmd.run()
    expect(result.changes).toEqual([{from: '9.4.2', jump: 'major', slug: 'woocommerce', to: '10.1.0'}])
    expect(result.skipped.map((s) => [s.slug, s.reason])).toEqual([
      ['akismet', 'current'],
      ['hello', 'latest'],
    ])
    expect(writeLocalConfig).toHaveBeenCalledWith({
      plugins: {akismet: '5.3.3', hello: 'latest', woocommerce: {active: false, version: '10.1.0'}},
    })
  })

  it('caps the jump with --patch and --minor', async () => {
    mockWporg({woocommerce: ['10.1.0', '9.5.1', '9.5.0', '9.4.5', '9.4.4-beta.1', '9.4.3']})
    const patch = await make({plugins: {woocommerce: '9.4.2'}}, ['--patch']).run()
    expect(patch.changes).toEqual([{from: '9.4.2', jump: 'patch', slug: 'woocommerce', to: '9.4.5'}])
    const minor = await make({plugins: {woocommerce: '9.4.2'}}, ['--minor']).run()
    expect(minor.changes).toEqual([{from: '9.4.2', jump: 'minor', slug: 'woocommerce', to: '9.5.1'}])
  })

  it('leaves wildcard constraints alone', async () => {
    mockWporg({woocommerce: ['9.5.0']})
    const result = await make({plugins: {woocommerce: '9.4.x'}}).run()
    expect(result.changes).toEqual([])
    expect(result.skipped.map((s) => s.reason)).toEqual(['unknown'])
    expect(writeLocalConfig).not.toHaveBeenCalled()
  })

  it('reports unknown when a cap has no version list to work with', async () => {
    mockWporg({woocommerce: []})
    const result = await make({plugins: {woocommerce: '9.4.2'}}, ['--patch']).run()
    expect(result.changes).toEqual([])
    expect(result.skipped.map((s) => s.reason)).toEqual(['unknown'])
  })

  it('only updates the named slugs', async () => {
    mockWporg({akismet: ['5.3.4'], woocommerce: ['9.5.1']})
    const result = await make({plugins: {akismet: '5.3.3', woocommerce: '9.4.2'}}, ['akismet']).run()
    expect(result.changes.map((c) => c.slug)).toEqual(['akismet'])
    expect(writeLocalConfig).toHaveBeenCalledWith({plugins: {akismet: '5.3.4', woocommerce: '9.4.2'}})
  })

  it('refuses a slug missing from loopress.json', async () => {
    const cmd = make({plugins: {akismet: '5.3.3'}}, ['nope', 'akismet', 'other'])
    await expect(cmd.run()).rejects.toThrow('Not in loopress.json: nope, other. Add it with `lps plugin add`.')
    expect(gotFn).not.toHaveBeenCalled()
  })

  it('writes nothing under --dry-run or when everything is current', async () => {
    mockWporg({akismet: ['5.3.4']})
    expect((await make({plugins: {akismet: '5.3.3'}}, ['--dry-run']).run()).changes).toHaveLength(1)
    expect((await make({plugins: {akismet: '5.3.4'}}).run()).changes).toHaveLength(0)
    expect(writeLocalConfig).not.toHaveBeenCalled()
  })

  it('skips plugins not on WordPress.org as unknown', async () => {
    mockWporg({})
    const result = await make({plugins: {'acf-pro': '6.0.0'}}).run()
    expect(result.skipped).toEqual([{reason: 'unknown', slug: 'acf-pro', version: '6.0.0'}])
    expect(process.exitCode).toBeUndefined()
  })

  it('reports an unreachable WordPress.org and sets the exit code under --json', async () => {
    gotFn.mockImplementation(() => ({
      async json() {
        throw new Error('network down')
      },
    }))
    const cmd = make({plugins: {akismet: '5.0.0'}})
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)
    const result = await cmd.run()
    expect(result.skipped).toEqual([{reason: 'error', slug: 'akismet', version: '5.0.0'}])
    expect(process.exitCode).toBe(1)
  })
})

describe('pickUpdate', () => {
  it('never moves to a prerelease or past the latest release under a cap', () => {
    expect(pickUpdate('1.0.0', '1.0.2', {'1.0.1': '', '1.0.3': '', '1.0.4-rc1': ''}, 'patch')).toBe('1.0.2')
  })

  it('skips prereleases and keeps every numeric segment of a candidate', () => {
    expect(pickUpdate('9.4.2', '9.5.0', {'9.4.3': '', '9.4.9-rc1': ''}, 'patch')).toBe('9.4.3')
    expect(pickUpdate('9.4.2', '9.5.0', {'9.4.3': '', '9.4.10': ''}, 'patch')).toBe('9.4.10')
    expect(pickUpdate('10.0.0', '11.0.0', {'10.0.1': ''}, 'patch')).toBe('10.0.1')
  })

  it('keeps the first of two equal versions and reads a missing list as empty', () => {
    expect(pickUpdate('9.4.2', '9.5.0', {'9.4.5': '', '9.4.05': ''}, 'patch')).toBe('9.4.5')
    expect(pickUpdate('9.4.2', '9.4.3', null, 'patch')).toBe('9.4.3')
  })

  it('returns null when nothing newer fits the cap', () => {
    expect(pickUpdate('1.0.0', '2.0.0', {'2.0.0': ''}, 'minor')).toBeNull()
    expect(pickUpdate('1.0.0', '1.0.0', undefined, undefined)).toBeNull()
  })
})
