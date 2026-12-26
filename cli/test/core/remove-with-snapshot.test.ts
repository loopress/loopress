import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readSnapshot} from '../../src/adapters/state/snapshot-store.js'
import {LoopressCommand} from '../../src/core/base.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {type ResourceStateProvider} from '../../src/core/resource-state.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

type RemoveOptions = Parameters<LoopressCommand['removeWithSnapshot']>[0]

class TestRemove extends LoopressCommand {
  async remove(options: RemoveOptions): Promise<boolean> {
    return this.removeWithSnapshot(options)
  }

  async run(): Promise<void> {}
}

let rootDir: string

function make(requestedEnv?: string) {
  const cmd = new TestRemove([], fakeOclifConfig)
  const logs = silenceLogs(cmd)
  const wp = {get: vi.fn(), post: vi.fn(async () => ({}))}
  Object.assign(cmd, {localConfig: {rootDir}, requestedEnv, siteConfig: makeEnv('staging', 'https://staging.acme.com'), wpClient: wp})
  return {cmd, log: () => logs.log.mock.calls.map(([message]) => message), warn: () => logs.warn.mock.calls.map(([message]) => message), wp}
}

function provider(...reads: Array<Error | ResourceState>): ResourceStateProvider {
  return {
    dirKind: 'option',
    local: async () => new Map(),
    async remote(_wp, onWarn) {
      onWarn('read the site')
      const next = reads.shift()
      if (next instanceof Error) throw next
      return next ?? new Map()
    },
    resource: 'option',
    title: 'Options',
  }
}

describe('LoopressCommand.removeWithSnapshot', () => {
  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-remove-'))
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  it('saves the states around the removal and prints the undo line for the requested environment', async () => {
    const {cmd, log, warn} = make('staging')

    const removed = await cmd.remove({
      id: 'a',
      payload: async (before) => ({count: before.size}),
      provider: provider(new Map([['a', 1]]), new Map()),
      remove: async () => true,
      removed: 'Removed a.',
    })

    expect(removed).toBe(true)
    expect(log()).toEqual(['Removed a.', 'Undo with `lps option rollback --env staging`.'])
    expect(warn()).toEqual(['read the site', 'read the site'])
    const snapshot = await readSnapshot(rootDir, 'option', 'staging')
    expect(snapshot).toMatchObject({afterState: {}, beforeState: {a: 1}, payload: {count: 1}})
  })

  it('names the command and leaves --env out when none was asked for', async () => {
    const {cmd, log} = make()

    await cmd.remove({id: 'a', command: 'theme style', provider: provider(new Map(), new Map()), remove: async () => true, removed: 'Removed.'})

    expect(log()).toEqual(['Removed.', 'Undo with `lps theme style rollback`.'])
    expect(await readSnapshot(rootDir, 'option', 'staging')).not.toHaveProperty('payload')
  })

  // With the removed item still in it, the next push would take the deletion for an outside change.
  it('keeps the state read before, without the removed item, when the site cannot be read after the removal', async () => {
    const {cmd, warn} = make()

    await cmd.remove({id: 'a', provider: provider(new Map([['a', 1], ['b', 2]]), new Error('down')), remove: async () => true, removed: 'Removed a.'})

    expect(warn()).toContain('Could not read the state of https://staging.acme.com after the removal: down')
    expect(await readSnapshot(rootDir, 'option', 'staging')).toMatchObject({afterState: {b: 2}, beforeState: {a: 1, b: 2}})
    expect((await readSnapshot(rootDir, 'option', 'staging')).afterState).not.toHaveProperty('a')
  })

  it('removes nothing when the site cannot be read first', async () => {
    const {cmd} = make()
    const remove = vi.fn(async () => true)

    const failing = provider(new Error('down'))
    await expect(cmd.remove({id: 'a', provider: failing, remove, removed: 'Removed a.'})).rejects.toThrow(
      'Could not read the state of https://staging.acme.com, so no snapshot can be saved and nothing was removed: down',
    )
    expect(remove).not.toHaveBeenCalled()
  })

  it('saves nothing and prints nothing when nothing was removed', async () => {
    const {cmd, log} = make()

    const options = {id: 'a', provider: provider(new Map(), new Map()), remove: async () => false, removed: 'Removed a.'}
    expect(await cmd.remove(options)).toBe(false)
    expect(log()).toEqual([])
    await expect(readSnapshot(rootDir, 'option', 'staging')).rejects.toThrow('No snapshots found')
  })

  it('still reports the removal when the snapshot cannot be saved, without an undo line', async () => {
    const {cmd, log, warn} = make()
    Object.assign(cmd, {localConfig: {rootDir: join(rootDir, 'file')}})
    writeFileSync(join(rootDir, 'file'), '')

    const options = {id: 'a', provider: provider(new Map(), new Map()), remove: async () => true, removed: 'Removed a.'}
    expect(await cmd.remove(options)).toBe(true)
    expect(log()).toEqual(['Removed a.'])
    expect(warn().at(-1)).toMatch(/^Could not save a rollback snapshot after this removal: /u)
  })
})
