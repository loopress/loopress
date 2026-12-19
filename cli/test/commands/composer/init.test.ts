import {confirm} from '@inquirer/prompts'
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import ComposerInit from '../../../src/commands/composer/init.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {readJson} from '../../helpers/read-json.js'

vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
}))

// Tests run without a TTY; default to interactive so the confirm-driven flows stay testable,
// and flip to false in the tests that cover the non-interactive policy.
const interactive = vi.hoisted(() => ({value: true}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({
  isInteractive: () => interactive.value,
}))

class TestComposerInit extends ComposerInit {
  setup(options: {dryRun: boolean; localConfig?: LoopressLocalConfig; siteConfig: EnvironmentConfig}) {
    this.dryRun = options.dryRun
    this.localConfig = options.localConfig ?? {}
    this.siteConfig = options.siteConfig
  }
}

function make(dryRun: boolean, localConfig: LoopressLocalConfig = {}) {
  const cmd = new TestComposerInit([], fakeOclifConfig)
  cmd.setup({dryRun, localConfig, siteConfig: makeEnv('production', 'https://acme.com')})
  const logs = silenceLogs(cmd)
  return {cmd, logs}
}

describe('composer init', () => {
  let dir: string

  beforeEach(() => {
    vi.clearAllMocks()
    interactive.value = true
    dir = mkdtempSync(join(tmpdir(), 'lps-composer-init-test-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('does not overwrite an existing composer.json in a non-interactive terminal', async () => {
    interactive.value = false
    const {writeFileSync} = await import('node:fs')
    writeFileSync(join(dir, 'composer.json'), '{"kept": true}')
    const {cmd, logs} = make(false)

    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('not overwriting'))
    expect(readJson(dir, 'composer.json')).toEqual({kept: true})
  })

  it('writes a composer.json for libraries only: no installers, allow-plugins, installer-paths or WPackagist', async () => {
    const {cmd, logs} = make(false)

    await cmd.run()

    expect(readJson(dir, 'composer.json')).toEqual({name: 'loopress/site-dependencies', require: {}})
    expect(logs.log).toHaveBeenCalledWith(`Wrote composer.json to ${join(dir, 'composer.json')}`)
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('loopress.json'))
  })

  it('does not write anything on dry-run', async () => {
    const {cmd, logs} = make(true)

    await cmd.run()

    expect(existsSync(join(dir, 'composer.json'))).toBe(false)
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('[dry-run] Would write composer.json'))
  })

  it('asks before overwriting an existing composer.json and aborts if declined', async () => {
    const {writeFileSync} = await import('node:fs')
    writeFileSync(join(dir, 'composer.json'), '{}')
    vi.mocked(confirm).mockResolvedValueOnce(false)
    const {cmd, logs} = make(false)

    await cmd.run()

    expect(confirm).toHaveBeenCalledWith({default: false, message: 'composer.json already exists. Overwrite?'})
    expect(logs.log).toHaveBeenCalledWith('Aborted.')
  })

  it('overwrites composer.json when confirmed', async () => {
    const {writeFileSync} = await import('node:fs')
    writeFileSync(join(dir, 'composer.json'), '{}')
    vi.mocked(confirm).mockResolvedValueOnce(true)
    const {cmd} = make(false)

    await cmd.run()

    expect(readJson(dir, 'composer.json')).toMatchObject({name: 'loopress/site-dependencies'})
  })

  it('writes composer.json under rootDir', async () => {
    mkdirSync(join(dir, 'wp'))
    const {cmd} = make(false, {rootDir: 'wp'})

    await cmd.run()

    expect(existsSync(join(dir, 'wp', 'composer.json'))).toBe(true)
  })
})
