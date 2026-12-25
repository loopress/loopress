import type * as oclif from '@oclif/core'
import type * as fsPromises from 'node:fs/promises'

import {existsSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {writeSnapshot} from '../../src/adapters/state/snapshot-store.js'
import {type LoopressCommand} from '../../src/core/base.js'
import {type ResourceStateProvider} from '../../src/core/resource-state.js'
import {resourceRollbackCommand} from '../../src/core/rollback-command.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

// The colors as visible tags.
vi.mock('@oclif/core', async (importOriginal) => {
  const core = await importOriginal<typeof oclif>()
  return {...core, ux: {...core.ux, colorize: (color: string, text: string) => `<${color}>${text}</${color}>`}}
})

const disk = vi.hoisted(() => ({rmFails: false}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>()
  return {
    ...fs,
    async rm(...args: Parameters<typeof fs.rm>) {
      if (disk.rmFails) throw new Error('EBUSY')
      return fs.rm(...args)
    },
  }
})

type Options = Parameters<typeof resourceRollbackCommand>[1]

describe('resourceRollbackCommand, its output and its temporary directory', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-rollback-output-'))
    disk.rmFails = false
    resetFakeOclifConfig()
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  const state = (entries: Record<string, string>) => new Map(Object.entries(entries))

  // A hook push that took `before` to `after`; the site still holds `after`.
  async function make(before: Record<string, string>, after: Record<string, string>, {payload, ...options}: Partial<Options> & {payload?: Record<string, unknown>} = {}) {
    await writeSnapshot({afterState: state(after), beforeState: state(before), environment: 'staging', ...(payload && {payload}), resource: 'hook', rootDir})
    const remote = vi.fn(async () => state(after))
    const provider: ResourceStateProvider = {dirKind: 'hook', local: async () => state({}), remote, resource: 'hook', snapshotPayload: async () => ({from: 'the files'}), title: 'Hooks'}
    const Command = resourceRollbackCommand('hook', {description: 'Roll back', pathNoun: 'hooks directory', provider, ...options}) as unknown as new (argv: string[], config: oclif.Config) => LoopressCommand
    const cmd = new Command([], fakeOclifConfig)
    const logs = silenceLogs(cmd)
    Object.assign(cmd, {localConfig: {rootDir}, siteConfig: makeEnv('staging', 'https://acme.com'), wpClient: {get: vi.fn(async () => []), post: vi.fn(async () => ({}))}})
    return {cmd, lines: () => logs.log.mock.calls.map(([line]) => line), remote, warnings: () => logs.warn.mock.calls.map(([line]) => line)}
  }

  const pushedDir = (): string => {
    const [call] = vi.mocked(fakeOclifConfig.runCommand).mock.calls
    return String(call?.[1]?.[0])
  }

  it('prints JSON with --json', async () => {
    const {cmd} = await make({}, {})
    expect((cmd.constructor as typeof LoopressCommand).enableJsonFlag).toBe(true)
  })

  it('colors what it restores: added, removed, changed', async () => {
    const {cmd, lines} = await make({changed: 'old', gone: 'x'}, {added: 'y', changed: 'new'}, {mirror: true, removable: () => ['added'], restore: vi.fn()})
    Object.assign(cmd, {dryRun: true})

    await cmd.run()

    expect(lines().slice(1, 5)).toEqual(['<bold>This would restore Hooks to:</bold>', '<green>  + gone</green>', '<red>  - added</red>', '<yellow>  ~ changed</yellow>'])
  })

  it('names every item it would delete, in the refusal', async () => {
    const {cmd, lines} = await make({}, {a: '1', b: '2'}, {mirror: true, removable: () => ['a', 'b'], restore: vi.fn()})

    await expect(cmd.run()).rejects.toThrow('This rollback deletes 2 items from https://acme.com (a, b). Re-run with --yes to confirm')
    expect(lines().at(-1)).toBe('Removes what is not in the snapshot: a, b')
  })

  it('removes what the push added when it mirrors the project', async () => {
    const restore = vi.fn()
    const {cmd} = await make({kept: '1'}, {added: '2', kept: '1'}, {mirror: true, restore})
    Object.assign(cmd, {yes: true})

    await cmd.run()

    expect(restore).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ids: ['kept'], remove: ['added']}))
  })

  it('names what it keeps when it does not', async () => {
    const {cmd, warnings, lines} = await make({}, {one: '1', two: '2'}, {restore: vi.fn()})
    Object.assign(cmd, {dryRun: true})

    await cmd.run()

    expect([...lines(), ...warnings()].join('\n')).toContain('one, two')
  })

  it('leaves no temporary directory after an ordinary push', async () => {
    const {cmd, warnings} = await make({a: '<?php // 1'}, {a: '<?php // 2'})

    await cmd.run()

    expect(warnings()).toEqual([])
    expect(existsSync(pushedDir())).toBe(false)
  })

  it('names every downgrade', async () => {
    const {cmd} = await make({a: '1'}, {a: '2'}, {downgrades: () => ['akismet 5.3 to 5.2', 'jetpack 14.0 to 13.0'], restore: vi.fn()})

    await expect(cmd.run()).rejects.toThrow('This rollback downgrades akismet 5.3 to 5.2, jetpack 14.0 to 13.0. ')
  })

  it.each([
    ['of the snapshot', {from: 'the snapshot'}, {from: 'the snapshot'}],
    ['of the files, for a snapshot saved without any', undefined, {from: 'the files'}],
  ])('reads the site with the extra data %s', async (_name, payload, expected) => {
    const {cmd, remote} = await make({a: '1'}, {a: '2'}, {restore: vi.fn(), ...(payload && {payload})})

    await cmd.run()

    expect(remote).toHaveBeenCalledWith(expect.anything(), expect.any(Function), expect.any(String), ['a'], expected)
  })

  it('leaves no temporary directory, and says nothing when the push already removed it', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (_id, argv) => {
      rmSync(String(argv?.[0]), {recursive: true})
    })
    const {cmd, warnings} = await make({a: '<?php // 1'}, {a: '<?php // 2'})

    await cmd.run()

    expect(warnings()).toEqual([])
    expect(existsSync(pushedDir())).toBe(false)
  })

  it('warns when the temporary directory cannot be removed, and still succeeds', async () => {
    disk.rmFails = true
    const {cmd, warnings} = await make({a: '<?php // 1'}, {a: '<?php // 2'})

    await expect(cmd.run()).resolves.toMatchObject({status: 'success'})

    expect(warnings()).toEqual([`Could not remove the temporary directory "${pushedDir()}": EBUSY`])
    rmSync(pushedDir(), {recursive: true})
  })

  it('documents itself with the topic and the folder of its resource', () => {
    const Command = resourceRollbackCommand('theme-style', {command: 'theme style', description: 'Roll back the styles', downgrades: () => [], pathNoun: 'styles directory'})

    expect(Command.args.path?.description).toBe('Path to styles directory (overrides project config)')
    expect(Command.description).toBe('Roll back the styles')
    expect(Command.enableJsonFlag).toBe(true)
    expect(Command.examples).toEqual([
      '$ lps theme style rollback',
      '$ lps theme style rollback --list',
      '$ lps theme style rollback --to 1732000000000',
      '$ lps theme style rollback --dry-run',
      '$ lps theme style rollback --clear',
    ])
    expect(Command.flags.clear?.description).toBe('Delete the snapshots of this resource, on this machine and on the site, instead of rolling back')
    expect(Command.flags.force).toMatchObject({default: false, description: 'Roll back even when it downgrades a package (database migrations are not undone)'})
    expect(Command.flags.list?.description).toBe('List available snapshots instead of rolling back')
    expect(Command.flags.overwrite?.description).toBe('Roll back even over changes made on the site outside Loopress since that push, which the rollback otherwise refuses, naming them')
    expect(Command.flags.to?.description).toBe('Roll back to this snapshot id instead of the most recent one')
  })
})
