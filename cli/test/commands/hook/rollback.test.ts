import {confirm} from '@inquirer/prompts'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import HookRollback from '../../../src/commands/hook/rollback.js'
import RouteRollback from '../../../src/commands/route/rollback.js'
import {type LoopressCommand} from '../../../src/core/base.js'
import {type CommandClass} from '../../../src/core/php-files-command.js'
import {type RollbackResult} from '../../../src/core/rollback-command.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))

const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))

type Rollback = CommandClass<Omit<LoopressCommand, 'run'> & {run(): Promise<RollbackResult>}>

let rootDir: string

const files = (entries: Record<string, string>) => Object.entries(entries).map(([filename, content]) => ({content, filename}))

function make(Command: unknown, argv: string[], remote: Record<string, string>, options: {dryRun?: boolean; yes?: boolean} = {}) {
  const cmd = new (Command as Rollback)(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  const wp = {get: vi.fn(async () => files(remote)), post: vi.fn(async () => ({}))}
  Object.assign(cmd, {dryRun: options.dryRun ?? false, localConfig: {rootDir}, siteConfig: makeEnv('staging', 'https://staging.acme.com'), wpClient: wp, yes: options.yes ?? false})
  return {cmd, logs, wp}
}

async function snapshot(resource: string, before: Record<string, string>, after: Record<string, string>): Promise<void> {
  await writeSnapshot({
    afterState: new Map(Object.entries(after)),
    beforeState: new Map(Object.entries(before)),
    environment: 'staging',
    resource,
    rootDir,
  })
}

describe.each([
  ['hook', HookRollback, 'loopress/v1/hook-files'],
  ['route', RouteRollback, 'loopress/v1/api-files'],
])('%s rollback mirrors the push', (resource, Command, endpoint) => {
  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-rollback-php-'))
    resetFakeOclifConfig()
    vi.clearAllMocks()
    interactive.value = false
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  it('deletes a file the push added, and lists it first', async () => {
    await snapshot(resource, {old: '<?php // old'}, {fresh: '<?php // fresh', old: '<?php // old'})
    const {cmd, logs, wp} = make(Command, [], {fresh: '<?php // fresh', old: '<?php // old'}, {yes: true})

    const result = await cmd.run()

    expect(result.status).toBe('success')
    expect(wp.post).toHaveBeenCalledWith(`${endpoint}/batch`, {files: [], prune: ['fresh']})
    const output = logs.log.mock.calls.map(([message]) => message).join('\n')
    expect(output).toContain('Removes what is not in the snapshot: fresh')
  })

  it('brings back a file the push pruned, and puts a changed one back', async () => {
    await snapshot(resource, {gone: '<?php // gone', kept: '<?php // v1'}, {kept: '<?php // v2'})
    const {cmd, wp} = make(Command, [], {kept: '<?php // v2'}, {yes: true})

    await cmd.run()

    expect(wp.post).toHaveBeenCalledWith(`${endpoint}/batch`, {
      files: [
        {content: '<?php // gone', filename: 'gone'},
        {content: '<?php // v1', filename: 'kept'},
      ],
      prune: [],
    })
  })

  it('lists what it would delete on a dry run and writes nothing', async () => {
    await snapshot(resource, {}, {fresh: '<?php // fresh'})
    const {cmd, logs, wp} = make(Command, [], {fresh: '<?php // fresh'}, {dryRun: true})

    const result = await cmd.run()

    expect(result.status).toBe('dry-run')
    expect(logs.log.mock.calls.map(([message]) => message).join('\n')).toContain('Would remove what is not in the snapshot: fresh')
    expect(wp.post).not.toHaveBeenCalled()
  })

  it('refuses to delete without --yes outside a terminal', async () => {
    await snapshot(resource, {}, {fresh: '<?php // fresh'})
    const {cmd, wp} = make(Command, [], {fresh: '<?php // fresh'})

    await expect(cmd.run()).rejects.toThrow('This rollback deletes 1 item')
    expect(wp.post).not.toHaveBeenCalled()
  })

  it('asks in a terminal, and deletes nothing when declined', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(false)
    await snapshot(resource, {}, {fresh: '<?php // fresh'})
    const {cmd, wp} = make(Command, [], {fresh: '<?php // fresh'})

    await expect(cmd.run()).rejects.toThrow('Aborted.')
    expect(wp.post).not.toHaveBeenCalled()
  })

  it('refuses when the site changed while waiting for the confirmation', async () => {
    interactive.value = true
    await snapshot(resource, {}, {fresh: '<?php // fresh'})
    const {cmd, wp} = make(Command, [], {fresh: '<?php // fresh'})
    vi.mocked(confirm).mockImplementationOnce(async () => {
      wp.get.mockResolvedValue(files({fresh: '<?php // fresh', late: '<?php // late'}))
      return true
    })

    await expect(cmd.run()).rejects.toThrow('changed while waiting for confirmation')
    expect(wp.post).not.toHaveBeenCalled()
  })
})
