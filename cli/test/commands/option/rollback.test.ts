import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import Rollback from '../../../src/commands/option/rollback.js'
import {type LoopressCommand} from '../../../src/core/base.js'
import {type CommandClass} from '../../../src/core/php-files-command.js'
import {type RollbackResult} from '../../../src/core/rollback-command.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => false}))

const ConcreteRollback = Rollback as unknown as CommandClass<Omit<LoopressCommand, 'run'> & {run(): Promise<RollbackResult>}>

describe('option rollback', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-option-rollback-test-'))
    resetFakeOclifConfig()
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  it('reads the Additional CSS post id of an older snapshot as neither a drift nor a change to restore', async () => {
    const state = new Map([['theme_mods_astra', {autoload: 'yes', value: {color: 'red', custom_css_post_id: 47}}]])
    await writeSnapshot({afterState: state, beforeState: state, environment: 'staging', resource: 'option', rootDir})
    const get = vi.fn().mockResolvedValue({autoload: 'yes', name: 'theme_mods_astra', value: {color: 'red'}})
    const cmd = new ConcreteRollback([], fakeOclifConfig)
    silenceLogs(cmd)
    Object.assign(cmd, {dryRun: false, localConfig: {rootDir}, siteConfig: makeEnv('staging'), wpClient: {get}, yes: false})

    expect((await cmd.run()).status).toBe('no-op')
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
  })
})
