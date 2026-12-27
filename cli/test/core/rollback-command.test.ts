import {confirm} from '@inquirer/prompts'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLastSeen, writeLastSeen} from '../../src/adapters/state/last-seen.js'
import {listSnapshots, writeSnapshot} from '../../src/adapters/state/snapshot-store.js'
import {type LoopressCommand} from '../../src/core/base.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {type CommandClass} from '../../src/core/php-files-command.js'
import {planPush} from '../../src/core/push-plan.js'
import {getResourceStateProvider, type ResourceStateProvider} from '../../src/core/resource-state.js'
import {resourceRollbackCommand, type RollbackRestore, type RollbackResult} from '../../src/core/rollback-command.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))

const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))

type Rollback = CommandClass<Omit<LoopressCommand, 'run'> & {run(): Promise<RollbackResult>}>

let rootDir: string

const state = (entries: Record<string, string>): ResourceState => new Map(Object.entries(entries))

function provider(...reads: Array<Record<string, string>>): ResourceStateProvider & {remote: ReturnType<typeof vi.fn>} {
  const remote = vi.fn(async () => state(reads.length > 1 ? (reads.shift() ?? {}) : (reads[0] ?? {})))
  return {dirKind: 'option', local: async () => state({}), remote, resource: 'demo', title: 'Demo items'}
}

type Options = Omit<Parameters<typeof resourceRollbackCommand>[1], 'description' | 'pathNoun'>

function make(options: Options, argv: string[] = [], flags: {dryRun?: boolean; env?: string; overwrite?: boolean; resource?: string; yes?: boolean} = {}) {
  const Command = resourceRollbackCommand(flags.resource ?? 'demo', {description: 'Roll back demo items', pathNoun: 'demo dir', ...options}) as unknown as Rollback
  const cmd = new Command(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  const wp = {delete: vi.fn(async () => ({deleted: 3})), get: vi.fn(async () => []), post: vi.fn(async () => ({}))}
  Object.assign(cmd, {
    dryRun: flags.dryRun ?? false,
    localConfig: {rootDir},
    overwrite: flags.overwrite ?? false,
    siteConfig: makeEnv(flags.env ?? 'staging', 'https://staging.acme.com'),
    wpClient: wp,
    yes: flags.yes ?? false,
  })
  const output = () => logs.log.mock.calls.map(([message]) => message).join('\n')
  const warnings = () => logs.warn.mock.calls.map(([message]) => message)
  return {cmd, logs, output, warnings, wp}
}

async function snapshot(before: Record<string, string>, after: Record<string, string>, {environment = 'staging', resource = 'demo'} = {}): Promise<void> {
  await writeSnapshot({afterState: state(after), beforeState: state(before), environment, resource, rootDir})
}

describe('resourceRollbackCommand', () => {
  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-rollback-command-'))
    resetFakeOclifConfig()
    vi.clearAllMocks()
    interactive.value = false
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  it('--clear deletes the snapshots here and on the site, and names both', async () => {
    await snapshot({a: '1'}, {a: '2'})
    const {cmd, output, wp} = make({provider: provider({})}, ['--clear'])

    expect(await cmd.run()).toEqual({cleared: {local: 1, site: 3}, snapshots: [], status: 'cleared'})
    expect(wp.delete).toHaveBeenCalledWith('loopress/v1/snapshots?resource=demo')
    expect(output()).toBe('Deleted 1 snapshot(s) on this machine and 3 on https://staging.acme.com.')
  })

  it('--clear names this machine only when the site keeps no snapshots', async () => {
    const {cmd, output, wp} = make({provider: provider({})}, ['--clear'])
    wp.delete.mockRejectedValueOnce(new Error('Not found (404).', {cause: {response: {statusCode: 404}}}))

    expect(await cmd.run()).toEqual({cleared: {local: 0, site: undefined}, snapshots: [], status: 'cleared'})
    expect(output()).toBe('Deleted 0 snapshot(s) on this machine.')
  })

  it('names the command topic, not the resource, when there is no snapshot', async () => {
    const {cmd} = make({command: 'demo thing', provider: provider({})})

    await expect(cmd.run()).rejects.toThrow('No snapshots found for "demo" on "staging". A snapshot is written automatically by `lps demo thing push`.')
  })

  it('asks before rolling back production', async () => {
    await snapshot({a: '1'}, {a: '2'}, {environment: 'production'})
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(false)
    const {cmd} = make({provider: provider({a: '2'})}, [], {env: 'production'})

    await expect(cmd.run()).rejects.toThrow('Aborted.')
    expect(confirm).toHaveBeenCalledWith({default: true, message: 'Roll back production (https://staging.acme.com)?'})
  })

  it("asks the provider for the snapshot's own items, whatever the local files track", async () => {
    await snapshot({a: '1'}, {a: '2', b: '2'})
    const remote = provider({a: '2', b: '2'})
    const {cmd} = make({provider: remote}, [], {dryRun: true})

    await cmd.run()

    expect(remote.remote).toHaveBeenCalledWith(expect.anything(), expect.any(Function), expect.any(String), ['a', 'b'], undefined)
  })

  it('renders the drift and the restore as indented patches, and reads the site once without a prompt', async () => {
    await snapshot({a: 'one\n\ntwo'}, {a: 'expected'})
    const remote = provider({a: 'drifted'})
    const {cmd, output} = make({provider: remote}, [], {dryRun: true})

    const result = await cmd.run()
    const {id} = result

    expect(result).toEqual({drift: {added: [], changed: ['a'], removed: []}, id: expect.stringMatching(/^\d+$/u), restored: {added: [], changed: ['a'], removed: []}, status: 'dry-run'})
    expect(remote.remote).toHaveBeenCalledTimes(1)
    const createdAt = /from (\S+) \(/u.exec(output())?.[1]
    expect(output()).toBe(
      [
        `Rolling back Demo items on https://staging.acme.com to the snapshot from ${createdAt} (${id})`,
        'Demo items has changed on https://staging.acme.com since that push:',
        '  ~ a',
        `    --- a\texpected (right after the ${createdAt} push)`,
        '    +++ a\tcurrent',
        '    @@ -1,1 +1,1 @@',
        '    -expected',
        '    +drifted',
        'This would restore Demo items to:',
        '  ~ a',
        '    --- a\tcurrent',
        `    +++ a\tsnapshot ${id}`,
        '    @@ -1,1 +1,3 @@',
        '    -drifted',
        '    +one',
        '    +',
        '    +two',
      ].join('\n'),
    )
  })

  it('lists what it adds and removes', async () => {
    await snapshot({a: '1'}, {b: '2'})
    const {cmd, output} = make({provider: provider({b: '2'})}, [], {dryRun: true})

    await cmd.run()

    expect(output()).toContain('This would restore Demo items to:\n  + a\n  - b')
  })

  it('refuses a drifted site outside a terminal without --overwrite', async () => {
    await snapshot({a: '1'}, {a: '2'})
    const {cmd} = make({provider: provider({a: '3'})})

    await expect(cmd.run()).rejects.toThrow(
      'The environment has changed outside Loopress since this snapshot was taken. Re-run with --overwrite to roll back anyway (overwriting those later changes).',
    )
  })

  it('re-reads the site after the drift prompt, and refuses when it moved', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(true)
    await snapshot({a: '1'}, {a: '2'})
    const remote = provider({a: '3'}, {a: '4'})
    const {cmd} = make({provider: remote, restore: vi.fn()})

    await expect(cmd.run()).rejects.toThrow('The environment changed while waiting for confirmation. Nothing was rolled back, re-run the rollback.')
    expect(confirm).toHaveBeenCalledWith({
      default: false,
      message: 'The environment has changed outside Loopress since this snapshot was taken. Roll back anyway, overwriting those later changes?',
    })
  })

  it('aborts when the drift prompt is declined', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(false)
    await snapshot({a: '1'}, {a: '2'})
    const restore = vi.fn()
    const {cmd} = make({provider: provider({a: '3'}), restore})

    await expect(cmd.run()).rejects.toThrow('Aborted.')
    expect(restore).not.toHaveBeenCalled()
  })

  it('asks before deleting what the push created, naming each item', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(true)
    await snapshot({a: '1'}, {a: '1', b: '2', c: '3'})
    const restore = vi.fn<RollbackRestore>(async () => {})
    const {cmd, output} = make({provider: provider({a: '1', b: '2', c: '3'}), removable: () => ['b', 'c'], restore})

    await cmd.run()

    expect(confirm).toHaveBeenCalledWith({default: false, message: 'Delete 2 items from https://staging.acme.com (b, c)?'})
    expect(output()).toContain('Removes what that push created: b, c')
    expect(restore).toHaveBeenCalledWith(expect.objectContaining({ids: [], remove: ['b', 'c']}))
  })

  it('refuses to delete outside a terminal without --yes', async () => {
    await snapshot({}, {b: '2'})
    const {cmd} = make({provider: provider({b: '2'}), removable: () => ['b']})

    await expect(cmd.run()).rejects.toThrow(
      'This rollback deletes 1 item from https://staging.acme.com (b). Re-run with --yes to confirm, or with --dry-run to only list them.',
    )
  })

  it('warns about what it keeps, and logs nothing about removing when nothing is removed', async () => {
    await snapshot({}, {b: '2'})
    const restore = vi.fn<RollbackRestore>(async () => {})
    const {cmd, output, warnings} = make({provider: provider({b: '2'}), restore}, [], {yes: true})

    // Kept, so not reported as removed: the result says what the rollback did.
    await expect(cmd.run()).resolves.toMatchObject({restored: {added: [], changed: [], removed: []}, status: 'success'})
    expect(restore).toHaveBeenCalledWith(expect.objectContaining({ids: [], remove: []}))
    expect(output()).not.toContain('Removes')
    expect(warnings()).toEqual([
      '1 item present now but not in this snapshot will NOT be removed (b): restoring only creates and updates, the same as `lps demo push`. Remove it by hand if that\'s part of undoing the original push.',
    ])
  })

  it('hands the restore its log, and says when it is done', async () => {
    await snapshot({a: '1'}, {a: '2'})
    const restore = vi.fn<RollbackRestore>(async ({log}) => {
      log('restored a')
    })
    const {cmd, output} = make({provider: provider({a: '2'}), restore})

    await expect(cmd.run()).resolves.toMatchObject({status: 'success'})
    expect(output()).toMatch(/restored a\nRolled back Demo items to the snapshot from \S+\.$/u)
  })

  // The outside-edit check of the next push compares with it: what the rollback wrote or removed is
  // Loopress's own change. An item it left alone keeps the state read before the restore.
  it('records what a restore of its own left on the site as last seen', async () => {
    await snapshot({a: '1'}, {a: '2', b: '2', other: '3'}, {resource: 'hook'})
    const current = provider({a: '2', b: '2', other: '3'}).remote
    const hooks = vi.spyOn(getResourceStateProvider('hook'), 'remote').mockImplementation(current)
    const {cmd} = make({removable: () => ['b'], restore: vi.fn<RollbackRestore>(async () => {})}, [], {resource: 'hook', yes: true})

    await cmd.run()
    hooks.mockRestore()

    const seen = await readLastSeen(rootDir, 'hook', 'staging')
    expect(seen?.state).toEqual(state({a: '1', other: '3'}))
    // A pull deletes a local file only when its key was seen: the one of the removed item has to go.
    expect(seen?.keys).toEqual(new Set(['a', 'b', 'other']))
  })

  it('keeps the baseline of an item a restore of its own did not touch', async () => {
    await snapshot({a: '1'}, {a: '2', other: '3'}, {resource: 'hook'})
    await writeLastSeen(rootDir, 'hook', 'staging', {keys: ['a', 'other'], state: state({a: '2', other: 'before an outside edit'})})
    const hooks = vi.spyOn(getResourceStateProvider('hook'), 'remote').mockImplementation(provider({a: '2', other: '3'}).remote)
    const {cmd} = make({restore: vi.fn<RollbackRestore>(async () => {})}, [], {resource: 'hook', yes: true})

    await cmd.run()
    hooks.mockRestore()

    expect((await readLastSeen(rootDir, 'hook', 'staging'))?.state).toEqual(state({a: '1', other: 'before an outside edit'}))
  })

  // A pruning push deletes without asking what the record holds: only a pull or a push of this
  // machine may add an item it did not know.
  it("does not record a teammate's item or edit this machine never saw", async () => {
    await writeLastSeen(rootDir, 'hook', 'staging', {keys: ['a', 'edited'], state: state({a: '1', edited: 'old'})})
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    const others = {edited: 'by a teammate', teammate: 'new'}
    await snapshot({a: '1', ...others}, {a: '2', ...others}, {resource: 'hook'})
    const hooks = vi.spyOn(getResourceStateProvider('hook'), 'remote').mockImplementation(provider({a: '2', ...others}).remote)
    const {cmd} = make({restore: vi.fn<RollbackRestore>(async () => {})}, [], {resource: 'hook', yes: true})

    await cmd.run()
    hooks.mockRestore()

    const seen = await readLastSeen(rootDir, 'hook', 'staging')
    expect(seen?.state).toEqual(new Map<string, unknown>([['a', '1'], ['edited', {unseen: true}], ['teammate', {unseen: true}]]))
    expect(seen?.keys).toEqual(new Set(['a', 'edited']))
    const next = {baseline: seen?.state, local: state({a: '1'}), overwrite: false, prunes: () => true, remote: state({a: '1', ...others})}
    expect(planPush(next).refused.ids).toEqual(['edited', 'teammate'])
  })

  // The site is back on the value this machine saw, but the last push had left another one there.
  it('still sees an outside edit that puts back what this machine saw before a newer push', async () => {
    await writeLastSeen(rootDir, 'hook', 'staging', {keys: ['a', 'b'], state: state({a: '1', b: 'old'})})
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    await snapshot({a: '1', b: 'old'}, {a: '2', b: 'new'}, {resource: 'hook'})
    const hooks = vi.spyOn(getResourceStateProvider('hook'), 'remote').mockImplementation(provider({a: '2', b: 'old'}).remote)
    const {cmd} = make({restore: vi.fn<RollbackRestore>(async () => {})}, ['--overwrite'], {overwrite: true, resource: 'hook', yes: true})

    await cmd.run()
    hooks.mockRestore()

    const seen = await readLastSeen(rootDir, 'hook', 'staging')
    const next = {baseline: seen?.state, local: state({a: '1', b: 'new'}), overwrite: false, remote: state({a: '1', b: 'old'})}
    expect(planPush(next).refused.ids).toEqual(['b'])
  })

  // Same newer push, but the items it left were then deleted on the site: a push must not bring them back.
  it('still sees the outside deletion of an item a newer push left on the site', async () => {
    await writeLastSeen(rootDir, 'hook', 'staging', {keys: ['a', 'b'], state: state({a: '1', b: 'old'})})
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    const others = {b: 'new', teammate: 'new'}
    await snapshot({a: '1', ...others}, {a: '2', ...others}, {resource: 'hook'})
    const hooks = vi.spyOn(getResourceStateProvider('hook'), 'remote').mockImplementation(provider({a: '2', ...others}).remote)
    const {cmd} = make({restore: vi.fn<RollbackRestore>(async () => {})}, [], {resource: 'hook', yes: true})

    await cmd.run()
    hooks.mockRestore()

    const seen = await readLastSeen(rootDir, 'hook', 'staging')
    const next = {baseline: seen?.state, local: state({a: '1', ...others}), overwrite: false, remote: state({a: '1'})}
    expect(planPush(next).refused.ids).toEqual(['b', 'teammate'])
  })

  it('lets the next pull delete the file of a removed item this machine had no record of', async () => {
    await writeLastSeen(rootDir, 'hook', 'staging', {keys: ['a'], state: state({a: '1'})})
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    await snapshot({a: '1'}, {a: '1', b: '2'}, {resource: 'hook'})
    const hooks = vi.spyOn(getResourceStateProvider('hook'), 'remote').mockImplementation(provider({a: '1', b: '2'}).remote)
    const {cmd} = make({removable: () => ['b'], restore: vi.fn<RollbackRestore>(async () => {})}, [], {resource: 'hook', yes: true})

    await cmd.run()
    hooks.mockRestore()

    const seen = await readLastSeen(rootDir, 'hook', 'staging')
    expect(seen?.state).toEqual(state({a: '1'}))
    expect(seen?.keys).toEqual(new Set(['a', 'b']))
  })

  it('refuses a downgrade without --force, and only warns with it', async () => {
    await snapshot({a: '1'}, {a: '2'})
    const downgrades = () => ['akismet 5.3 to 5.2']
    const message = 'This rollback downgrades akismet 5.3 to 5.2. A downgrade only replaces files, it does not undo database migrations the newer version ran, which can break the site.'

    const refused = make({downgrades, provider: provider({a: '2'}), restore: vi.fn()})
    await expect(refused.cmd.run()).rejects.toThrow(`${message} Re-run with --force to roll back anyway.`)

    const forced = make({downgrades, provider: provider({a: '2'}), restore: vi.fn()}, ['--force'])
    await expect(forced.cmd.run()).resolves.toMatchObject({status: 'success'})
    expect(forced.warnings()).toEqual([message])
  })

  describe('after a push that did not finish', () => {
    // An earlier push, then one of `a` and `b` that was cut.
    const cut = async () => {
      const before = {a: '1', b: '1', c: '1'}
      await snapshot({a: '0'}, before)
      return writeSnapshot({
        afterState: state(before),
        beforeState: state(before),
        environment: 'staging',
        resource: 'demo',
        rootDir,
        unfinished: {planned: {a: '2', b: '2'}, writes: ['a', 'b']},
      })
    }

    const restored = (restore: ReturnType<typeof vi.fn<RollbackRestore>>) => restore.mock.calls[0]?.[0]

    it('restores the state before it with --yes, says it was cut, and calls nothing an outside change', async () => {
      await cut()
      const restore = vi.fn<RollbackRestore>(async () => {})
      const {cmd, output} = make({provider: provider({a: '2', b: '1', c: 'edited'}), restore}, [], {yes: true})

      await expect(cmd.run()).resolves.toMatchObject({drift: undefined, restored: {added: [], changed: ['a'], removed: []}, status: 'success', unfinished: true})

      expect(restored(restore)?.ids).toEqual(['a'])
      expect(restored(restore)?.snapshot.beforeState.a).toBe('1')
      expect(output()).toContain('did not finish: what it had time to write is unknown')
      expect(output()).not.toContain('has changed on')
    })

    it('asks first in a terminal, and refuses outside one without --yes', async () => {
      await cut()
      const refused = make({provider: provider({a: '2', b: '1', c: '1'}), restore: vi.fn()})
      await expect(refused.cmd.run()).rejects.toThrow('That push did not finish. Check what this rollback restores above, then re-run with --yes to confirm.')
      expect(refused.output()).toContain('~ a')

      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(false)
      const declined = make({provider: provider({a: '2', b: '1', c: '1'}), restore: vi.fn()})
      await expect(declined.cmd.run()).rejects.toThrow('Aborted.')
      expect(confirm).toHaveBeenCalledWith({default: false, message: 'That push did not finish. Restore what is shown above?'})

      vi.mocked(confirm).mockResolvedValueOnce(true)
      const accepted = make({provider: provider({a: '2', b: '1', c: '1'}), restore: vi.fn()})
      await expect(accepted.cmd.run()).resolves.toMatchObject({status: 'success'})
    })

    it('refuses over a value it cannot tell from an outside change without --overwrite, naming the push that was cut', async () => {
      await cut()
      const values = {a: '2', b: 'edited', c: '1'}
      const {cmd, output} = make({provider: provider(values), restore: vi.fn()}, [], {yes: true})
      await expect(cmd.run()).rejects.toThrow('That push did not finish, and these values may come from it or from a change made on the site since. Re-run with --overwrite to roll back anyway (overwriting them).')
      expect(output()).toContain('Neither what Demo items held on https://staging.acme.com before that push nor what it was writing:')

      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      await expect(make({provider: provider(values), restore: vi.fn()}).cmd.run()).resolves.toMatchObject({status: 'success'})
      expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message: expect.stringMatching(/did not finish.*Roll back anyway, overwriting them\?$/u) as string}))

      const forced = make({provider: provider(values), restore: vi.fn()}, ['--overwrite'], {overwrite: true})
      await expect(forced.cmd.run()).resolves.toMatchObject({drift: {changed: ['b']}, restored: {changed: ['a', 'b']}})
    })

    it('names the snapshot before it when it wrote nothing', async () => {
      await cut()
      const {cmd, output} = make({provider: provider({a: '1', b: '1', c: '1'}), restore: vi.fn()})

      await expect(cmd.run()).resolves.toMatchObject({status: 'no-op', unfinished: true})

      const list = await listSnapshots(rootDir, 'demo', 'staging')
      expect(output()).toContain(`That push changed nothing on the site. To undo the one before it: \`lps demo rollback --to ${list[1]?.id}\`.`)
    })

    it('marks it in the list', async () => {
      const id = await cut()
      const {cmd, output} = make({provider: provider({})}, ['--list'])

      await cmd.run()

      expect(output()).toMatch(new RegExp(String.raw`${id}  \S+  \(push did not finish\)`, 'u'))
      expect(output().match(/did not finish/gu)).toHaveLength(1)
    })
  })

  describe('after a rollback that did not finish', () => {
    it('goes on with it, over what it was already told to overwrite', async () => {
      const target = await writeSnapshot({afterState: state({a: '2', b: '2'}), beforeState: state({a: '1', b: '1'}), environment: 'staging', resource: 'demo', rootDir})
      // It had been accepted over an edit of `b`, and restored `a` before it was cut.
      const resumed = await writeSnapshot({
        afterState: state({a: '2', b: 'edited'}),
        beforeState: state({a: '2', b: 'edited'}),
        environment: 'staging',
        resource: 'demo',
        rootDir,
        unfinished: {planned: {a: '1', b: '1'}, rollbackOf: target, writes: ['a', 'b']},
      })
      const restore = vi.fn<RollbackRestore>(async () => {})
      const {cmd, output} = make({provider: provider({a: '1', b: 'edited'}), restore})

      await expect(cmd.run()).resolves.toMatchObject({drift: undefined, id: target, restored: {changed: ['b']}, status: 'success'})

      expect(output()).toContain('did not finish, going on with it')
      expect(output()).toContain(`lps demo rollback --to ${resumed}`)
    })

    it('undoes it with --to, back to what the site held before it', async () => {
      const target = await writeSnapshot({afterState: state({a: '2'}), beforeState: state({a: '1'}), environment: 'staging', resource: 'demo', rootDir})
      const resumed = await writeSnapshot({
        afterState: state({a: '2', b: '2'}),
        beforeState: state({a: '2', b: '2'}),
        environment: 'staging',
        resource: 'demo',
        rootDir,
        unfinished: {planned: {a: '1', b: '1'}, rollbackOf: target, writes: ['a', 'b']},
      })
      const restore = vi.fn<RollbackRestore>(async () => {})
      const {cmd} = make({provider: provider({a: '1', b: '2'}), restore}, ['--to', resumed], {yes: true})

      await expect(cmd.run()).resolves.toMatchObject({id: resumed, restored: {changed: ['a']}})
      expect(restore.mock.calls[0]?.[0].snapshot.beforeState).toEqual({a: '2', b: '2'})
    })
  })

  it('pushes the restored items through the resource push command', async () => {
    await snapshot({a: '<?php // 1'}, {a: '<?php // 2'}, {resource: 'hook'})
    const {cmd, output} = make({command: 'demo thing', provider: provider({a: '<?php // 2'})}, [], {resource: 'hook'})

    await cmd.run()

    expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('demo:thing:push', [expect.stringContaining('loopress-rollback-hook-'), '--env', 'staging', '--yes', '--overwrite', '--rollback-of', expect.stringMatching(/^\d+$/u)])
    expect(output()).toMatch(/Rolled back Demo items to the snapshot from \S+\.$/u)
  })
})
