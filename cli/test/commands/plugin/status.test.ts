import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Status from '../../../src/commands/plugin/status.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {lockManaging} from '../../helpers/composer-lock.js'
import {notFoundError} from '../../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

class TestStatus extends Status {
  setup(config: LoopressLocalConfig, siteConfig: EnvironmentConfig) {
    this.localConfig = config
    this.siteConfig = siteConfig
  }
}

function make(config: LoopressLocalConfig, get: ReturnType<typeof vi.fn>) {
  const cmd = new TestStatus([], fakeOclifConfig)
  cmd.setup(config, makeEnv('production', 'https://acme.com'))
  const logs = silenceLogs(cmd)
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get}
  return {cmd, logs}
}

const native = (slug: string, version = '1.0.0', status = 'active') => ({
  name: slug,
  plugin: `${slug}/${slug}.php`,
  status,
  version,
})

function getWith(installed: unknown[], lock: null | string = null) {
  return vi.fn(async (path: string) => {
    if (path === 'loopress/v1/composer/lock') {
      if (lock === null) throw notFoundError()
      return {composerLock: lock}
    }

    return installed
  })
}

describe('plugin status', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-plugin-status-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('reports clean when everything matches: installed, managed, active, at the pinned version', async () => {
    const {cmd, logs} = make(
      {plugins: {akismet: '5.3.3'}},
      getWith([native('akismet', '5.3.3', 'active')], lockManaging('plugin', 'akismet')),
    )

    const result = await cmd.run()

    expect(result).toEqual({
      drift: false,
      inactive: [],
      missing: [],
      status: 'clean',
      untrackedActive: [],
      wrongVersion: [],
    })
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Clean, matches loopress.json'))
  })

  it('flags a manifest plugin that is not installed at all', async () => {
    const {cmd, logs} = make({plugins: {akismet: '5.3.3'}}, getWith([]))

    await expect(cmd.run()).rejects.toThrow('EEXIT: 1')

    expect(logs.log).toHaveBeenCalledWith('Not installed: akismet')
  })

  it('flags a version mismatch against a managed plugin', async () => {
    const {cmd, logs} = make(
      {plugins: {akismet: '5.3.3'}},
      getWith([native('akismet', '5.0.0', 'active')], lockManaging('plugin', 'akismet')),
    )

    await expect(cmd.run()).rejects.toThrow('EEXIT: 1')

    expect(logs.log).toHaveBeenCalledWith('Version drift: akismet is 5.0.0, loopress.json pins 5.3.3')
  })

  it('flags a pinned plugin that is installed but inactive', async () => {
    const {cmd, logs} = make(
      {plugins: {akismet: '5.3.3'}},
      getWith([native('akismet', '5.3.3', 'inactive')], lockManaging('plugin', 'akismet')),
    )

    await expect(cmd.run()).rejects.toThrow('EEXIT: 1')

    expect(logs.log).toHaveBeenCalledWith('Pinned but inactive: akismet')
  })

  it('flags a plugin recorded as inactive that is active on the site, and accepts one that is inactive', async () => {
    const {cmd, logs} = make(
      {plugins: {akismet: {active: false, version: '5.3.3'}, 'hello-dolly': {active: false, version: '1.7.2'}}},
      getWith(
        [native('akismet', '5.3.3', 'active'), native('hello-dolly', '1.7.2', 'inactive')],
        lockManaging('plugin', 'akismet', 'hello-dolly'),
      ),
    )

    await expect(cmd.run()).rejects.toThrow('EEXIT: 1')

    expect(logs.log).toHaveBeenCalledWith('Pinned inactive but active: akismet')
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Pinned but inactive'))
  })

  it('returns the whole report with --json, exit code 1, instead of a bare "EEXIT: 1"', async () => {
    const {cmd} = make(
      {plugins: {acme: '1.0.0', akismet: '5.3.3', 'hello-dolly': '1.7.2', woocommerce: '9.0.0'}},
      getWith(
        [native('acme'), native('akismet', '5.0.0'), native('hello-dolly', '1.7.2', 'inactive'), native('jetpack')],
        lockManaging('plugin', 'akismet', 'hello-dolly', 'jetpack'),
      ),
    )
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)
    const {exitCode} = process

    try {
      expect(await cmd.run()).toMatchObject({
        collisions: ['acme'],
        drift: true,
        inactive: ['hello-dolly'],
        missing: ['woocommerce'],
        removed: ['jetpack'],
        status: 'drift',
        wrongVersion: [{live: '5.0.0', pinned: '5.3.3', slug: 'akismet'}],
      })
      expect(process.exitCode).toBe(1)
    } finally {
      process.exitCode = exitCode
    }
  })

  it('flags a plugin managed by Loopress but dropped from loopress.json', async () => {
    const {cmd, logs} = make({}, getWith([native('akismet', '5.3.3', 'active')], lockManaging('plugin', 'akismet')))

    await expect(cmd.run()).rejects.toThrow('EEXIT: 1')

    expect(logs.log).toHaveBeenCalledWith('Managed by Loopress but dropped from loopress.json: akismet')
  })

  it('flags a collision (installed outside Loopress) separately from "not installed"', async () => {
    const {cmd, logs} = make({plugins: {akismet: '5.3.3'}}, getWith([native('akismet', '5.3.3', 'active')], null))

    await expect(cmd.run()).rejects.toThrow('EEXIT: 1')

    expect(logs.log).toHaveBeenCalledWith('Installed outside Loopress (run `plugin push --force`): akismet')
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Not installed'))
  })

  it('reports an untracked-active plugin without treating it as drift (no exit, status stays clean)', async () => {
    const {cmd, logs} = make({}, getWith([native('woocommerce', '9.0.0', 'active')], null))

    const result = await cmd.run()

    expect(result).toEqual({
      drift: false,
      inactive: [],
      missing: [],
      status: 'clean',
      unexpectedlyActive: [],
      untrackedActive: ['woocommerce'],
      wrongVersion: [],
    })
    expect(logs.log).toHaveBeenCalledWith('Active but untracked: woocommerce')
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Clean, matches loopress.json'))
  })

  it('does not flag an untracked plugin that is installed but inactive', async () => {
    const {cmd, logs} = make({}, getWith([native('woocommerce', '9.0.0', 'inactive')], null))

    const result = await cmd.run()

    expect(result.status).toBe('clean')
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Clean, matches loopress.json'))
  })

  it('propagates a non-404 error fetching the instance lock', async () => {
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/composer/lock') throw new Error('server error', {cause: {response: {statusCode: 500}}})
      return []
    })
    const {cmd} = make({plugins: {akismet: '5.3.3'}}, get)

    await expect(cmd.run()).rejects.toThrow('server error')
  })
})

describe('plugin status report', () => {
  it('lists every kind of drift on its own line, comma separated, then exits 1', async () => {
    const get = getWith(
      [
        native('owned', '1.0.0'),
        native('owned2', '1.0.0'),
        native('old', '1.0.0'),
        native('sleepy', '1.0.0', 'inactive'),
        native('sleepy2', '1.0.0', 'inactive'),
        native('awake', '1.0.0'),
        native('awake2', '1.0.0'),
        native('dropped', '1.0.0'),
        native('dropped2', '1.0.0'),
        native('stray', '1.0.0'),
        native('stray2', '1.0.0'),
      ],
      lockManaging('plugin', 'old', 'sleepy', 'sleepy2', 'awake', 'awake2', 'dropped', 'dropped2'),
    )
    const {cmd, logs} = make(
      {
        plugins: {
          awake: {active: false, version: '1.0.0'},
          awake2: {active: false, version: '1.0.0'},
          ghost: '1.0.0',
          ghost2: '1.0.0',
          old: '2.0.0',
          owned: '1.0.0',
          owned2: '1.0.0',
          sleepy: '1.0.0',
          sleepy2: '1.0.0',
        },
      },
      get,
    )
    const exit = vi.spyOn(cmd, 'exit').mockImplementation(() => {
      throw new Error('exit')
    })

    await expect(cmd.run()).rejects.toThrow('exit')

    expect(get).toHaveBeenCalledWith('wp/v2/plugins')
    expect(exit).toHaveBeenCalledWith(1)
    expect(logs.log.mock.calls).toEqual([
      ['Not installed: ghost, ghost2'],
      ['Installed outside Loopress (run `plugin push --force`): owned, owned2'],
      ['Version drift: old is 1.0.0, loopress.json pins 2.0.0'],
      ['Pinned but inactive: sleepy, sleepy2'],
      ['Pinned inactive but active: awake, awake2'],
      ['Managed by Loopress but dropped from loopress.json: dropped, dropped2'],
      ['Active but untracked: stray, stray2'],
    ])
  })

  it('prints only the kind of drift found', async () => {
    const {cmd, logs} = make({plugins: {ghost: '1.0.0'}}, getWith([]))
    vi.spyOn(cmd, 'exit').mockImplementation(() => {
      throw new Error('exit')
    })

    await expect(cmd.run()).rejects.toThrow('exit')

    expect(logs.log.mock.calls).toEqual([['Not installed: ghost']])
  })
})
