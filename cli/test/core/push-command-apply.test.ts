import {Listr} from 'listr2'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {activateExclusions, withoutExcluded} from '../../src/adapters/files/exclude.js'
import {readLastSeen, writeLastSeen} from '../../src/adapters/state/last-seen.js'
import {listSnapshots, readSnapshot, writeSnapshot} from '../../src/adapters/state/snapshot-store.js'
import {LoopressCommand} from '../../src/core/base.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {
  ChangedDuringPushError,
  type PartialPush,
  type PushBatch,
  type PushChange,
  PushCommand,
  startDeploymentCollector,
  stopDeploymentCollector,
} from '../../src/core/push-command.js'
import {type ResourceStateProvider} from '../../src/core/resource-state.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {listrInstances, outputsOf, resetListrInstances, titlesOf} from '../helpers/listr.js'

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../helpers/listr.js')
  return createListrMock()
})
const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))
const prompts = vi.hoisted(() => ({confirm: vi.fn()}))
vi.mock('@inquirer/prompts', () => prompts)

const SITE: EnvironmentConfig = {addedAt: '2024-01-01', name: 'test', type: 'staging', url: 'https://example.com'}

type ApplyOptions = {
  beforeState: ResourceState | undefined
  changes?: PushChange[]
  dir: string
  failed: (count: number) => string
  leftOutFiles?: boolean
  provider: ResourceStateProvider
}
type Batch = {id: (item: string) => string; items: string[]; plural: string; removes: string[]; write: (items: string[]) => Promise<void>}

// The protected methods a resource's push command builds on, called here as it would.
type Exposed = {
  applyPush(options: ApplyOptions, writes: () => Promise<void>): Promise<void>
  captureBeforePushState(provider: ResourceStateProvider, dir: string, writes?: (id: string) => boolean, prunes?: (id: string) => boolean): Promise<ResourceState | undefined>
  countPush(changed: number, unchanged?: number): void
  dryRun: boolean
  failedCount: number
  failOnLeftOutFiles(): void
  finally(error: Error | undefined): Promise<void>
  id: string | undefined
  idsFromElsewhere(resource: string): Promise<boolean>
  init(): Promise<void>
  inSync: boolean
  jsonEnabled(): boolean
  localConfig: Record<string, unknown>
  log(message?: string): void
  overwrite: boolean
  partialPush?: PartialPush
  previewChanges: PushChange[]
  previewStates?: {local: ResourceState; remote: ResourceState}
  projectEnvironments: EnvironmentConfig[]
  recordDeployment(status: 'failure' | 'success'): Promise<void>
  recordSuccess(): Promise<void>
  refuseInApply(ids: string[]): void
  reportTaskFailure(message: string, error: unknown, task?: {output: string}): never
  siteConfig: EnvironmentConfig
  skipFile(message: string): void
  skipUnchanged(items: string[], id: (item: string) => string, plural: string, changes?: PushChange[]): string[]
  toErrorJson(error: unknown): unknown
  warn(input: Error | string): Error | string
  warnEnvironmentUrls(items: Array<{id: string; value: unknown}>): void
  wouldPush(message: string, task?: {output: string}): void
  wpClient: unknown
  writePlanned(batch: PushBatch<string>): Promise<string[]>
  writePlannedAll(write: () => Promise<void>, force?: boolean): Promise<boolean>
  writePlannedBatch(batch: Batch): Promise<void>
}

class TestPush extends PushCommand {
  async run(): Promise<void> {}
}

type State = Record<string, unknown>
const stateOf = (state: State): ResourceState => new Map(Object.entries(state))
const same = (id: string): string => id
const failed = (count: number): string => `${count} failed.`
const isId =
  (...ids: string[]) =>
  (id: string): boolean =>
    ids.includes(id)

describe('PushCommand apply', () => {
  let rootDir: string
  // What the push did, in order, as the user sees it.
  let logs: string[]
  let warnings: string[]
  let post: ReturnType<typeof vi.fn>

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-push-apply-'))
    logs = []
    warnings = []
    post = vi.fn(async () => ({}))
    interactive.value = false
    prompts.confirm.mockReset()
    resetListrInstances()
  })

  afterEach(() => {
    stopDeploymentCollector()
    vi.useRealTimers()
    rmSync(rootDir, {force: true, recursive: true})
  })

  function make(options: {dryRun?: boolean; id?: string; overwrite?: boolean} = {}): Exposed {
    const cmd = new TestPush([], {} as never) as unknown as Exposed
    cmd.id = options.id
    cmd.dryRun = options.dryRun ?? false
    cmd.overwrite = options.overwrite ?? false
    cmd.siteConfig = SITE
    cmd.localConfig = {rootDir}
    cmd.wpClient = {post}
    vi.spyOn(cmd, 'log').mockImplementation((message) => {
      logs.push(message ?? '')
    })
    vi.spyOn(cmd, 'warn').mockImplementation((input) => {
      warnings.push(String(input))
      return input
    })
    return cmd
  }

  function provider({payload, ...options}: {local?: State; onRemote?: (warn: (message: string) => void) => void; payload?: Record<string, unknown>; remote?: State} = {}): ResourceStateProvider {
    const provided: ResourceStateProvider = {
      dirKind: 'snippet',
      local: async () => stateOf(options.local ?? {}),
      async remote(_wp: unknown, warn: (message: string) => void) {
        options.onRemote?.(warn)
        return stateOf(options.remote ?? {})
      },
      resource: 'snippet',
      ...(payload && {snapshotPayload: async () => payload}),
      title: 'Snippets',
    }
    return provided
  }

  const snapshots = async () => listSnapshots(rootDir, 'snippet', 'test')
  const lastSeenState = async () => {
    const seen = await readLastSeen(rootDir, 'snippet', 'test')
    return seen?.state && Object.fromEntries(seen.state)
  }

  describe('applyPush()', () => {
    it('rethrows the error of a push that wrote nothing, with no partial report', async () => {
      const cmd = make()
      const error = new Error('locations file unreadable')

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}, async () => {
          throw error
        }),
      ).rejects.toBe(error)

      expect(warnings).toEqual([])
      expect(cmd.partialPush).toBeUndefined()
    })

    it('reports what was written when a later step throws, then rethrows that error', async () => {
      const cmd = make({id: 'theme:child:push'})
      const error = new Error('locations file unreadable')

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider({remote: {a: 1, b: 1}})}, async () => {
          await cmd.writePlanned({id: same, items: ['a', 'b'], async write() {}})
          throw error
        }),
      ).rejects.toBe(error)

      const [snapshot] = await snapshots()
      expect(warnings).toEqual([
        `This push stopped partway and was not rolled back. Written: a, b. Restore point: snapshot ${snapshot?.id}, undo with \`lps theme child rollback --env test --to ${snapshot?.id}\`.`,
      ])
      expect(cmd.partialPush).toEqual({failed: [], restorePoint: snapshot?.id, written: ['a', 'b']})
    })

    it('reports the failed items when a later step throws and nothing was written', async () => {
      const cmd = make()
      const error = new Error('locations file unreadable')

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}, async () => {
          await cmd.writePlanned({
            id: same,
            items: ['a', 'b'],
            async write(item) {
              throw new Error(`${item} refused`)
            },
          })
          throw error
        }),
      ).rejects.toBe(error)

      expect(warnings).toEqual(['This push stopped partway and was not rolled back. Written: nothing, failed: a, b. No restore point was saved by this push.'])
    })

    it('throws the first write error when no failure was counted', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}, async () => {
          await cmd.writePlanned({
            id: same,
            items: ['a', 'b'],
            async write(item) {
              throw new Error(`${item} refused`)
            },
          })
        }),
      ).rejects.toEqual(new Error('a refused'))
    })

    it('ends with the count of failures when each was reported already', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}, async () => {
          await cmd.writePlanned({
            id: same,
            items: ['a', 'b'],
            async write(item) {
              cmd.reportTaskFailure(`${item} refused`, new Error(`${item} refused`))
            },
          })
        }),
      ).rejects.toEqual(expect.objectContaining({message: '2 failed.'}))
    })

    it('tells the site about a push that landed, under the command id, never on a dry run', async () => {
      const options = {beforeState: undefined, dir: rootDir, failed, provider: provider()}
      await make({dryRun: true, id: 'snippet:push'}).applyPush(options, async () => {})
      await make().applyPush(options, async () => {})
      expect(post).not.toHaveBeenCalled()

      await make({id: 'snippet:push'}).applyPush(options, async () => {})
      expect(post).toHaveBeenCalledExactlyOnceWith('loopress/v1/pushes', {resource: 'snippet:push'}, {timeoutMs: 5000})
    })

    it('reports a failure counted by a step of its own as a push that stopped partway', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}, async () => {
          cmd.failedCount = 1
        }),
      ).rejects.toThrow('1 failed.')

      expect(warnings).toEqual(['This push stopped partway and was not rolled back. Written: nothing. No restore point was saved by this push.'])
    })

    it('does not call a push that only refused items a partial one', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}, async () => {
          cmd.refuseInApply(['a', 'b'])
        }),
      ).rejects.toThrow('2 failed.')

      expect(warnings).toEqual([])
    })

    it('names the topic from the resource when the command has no id, and quotes an environment name with spaces', async () => {
      const cmd = make()
      cmd.siteConfig = {...SITE, name: "the client's site"}

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider({remote: {a: 1}})}, async () => {
          await cmd.writePlanned({id: same, items: ['a'], async write() {}})
          cmd.failedCount = 1
        }),
      ).rejects.toThrow('1 failed.')

      expect(warnings[0]).toContain(String.raw`undo with ${'`'}lps snippet rollback --env 'the client'\''s site' --to `)
    })

    it.each([['pre-prod_2.eu', 'pre-prod_2.eu'], ['pre prod', "'pre prod'"], ['prod!', "'prod!'"], ['!prod', "'!prod'"]])(
      'writes the environment %s as one shell word',
      async (name, word) => {
        const cmd = make()
        cmd.siteConfig = {...SITE, name}

        await expect(
          cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider({remote: {a: 1}})}, async () => {
            await cmd.writePlanned({id: same, items: ['a'], async write() {}})
            cmd.failedCount = 1
          }),
        ).rejects.toThrow('1 failed.')

        expect(warnings[0]).toContain(`--env ${word} --to `)
      },
    )

    it('keeps the partial result of a dry run for the JSON error, without a warning', async () => {
      const cmd = make({dryRun: true})

      await expect(
        cmd.applyPush({beforeState: undefined, dir: rootDir, failed, provider: provider()}, async () => {
          cmd.failedCount = 1
        }),
      ).rejects.toThrow('1 failed.')

      expect(warnings).toEqual([])
      expect(cmd.partialPush).toEqual({failed: [], restorePoint: null, written: []})
    })

    it('fails on the files left out only when asked to', async () => {
      const options = {beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}
      const lenient = make()
      await lenient.applyPush(options, async () => {
        lenient.skipFile('Skipping "a.json": bad JSON')
      })

      const strict = make()
      await expect(
        strict.applyPush({...options, leftOutFiles: true}, async () => {
          strict.skipFile('Skipping "a.json": bad JSON')
          strict.skipFile('Skipping "b.json": bad JSON')
        }),
      ).rejects.toThrow('2 files left out because they could not be read: a.json, b.json.')
    })

    it('forgets the plan it was given once done', async () => {
      const cmd = make()
      const write = vi.fn(async () => {})
      await cmd.applyPush({beforeState: undefined, changes: [{id: 'a', status: 'unchanged'}], dir: rootDir, failed, provider: provider()}, async () => {
        await cmd.writePlanned({id: same, items: ['a'], write})
      })
      expect(write).not.toHaveBeenCalled()

      await cmd.writePlanned({id: same, items: ['a'], write})

      expect(write).toHaveBeenCalledOnce()
    })

    it('lists what it removes before writing', async () => {
      const cmd = make()
      const changes: PushChange[] = [{id: 'a', status: 'removed'}, {id: 'b', status: 'changed'}, {id: 'c', status: 'removed'}]

      await cmd.applyPush({beforeState: undefined, changes, dir: rootDir, failed, provider: provider()}, async () => {
        logs.push('writes')
      })

      expect(logs).toEqual(['Removing what the project no longer has: a, c', 'writes'])
    })

    it('says nothing about removals when there are none, or on a dry run', async () => {
      const options = {beforeState: undefined, dir: rootDir, failed, provider: provider()}

      await make().applyPush({...options, changes: [{id: 'b', status: 'changed'}]}, async () => {})
      await make({dryRun: true}).applyPush({...options, changes: [{id: 'a', status: 'removed'}]}, async () => {})

      expect(logs).toEqual([])
    })
  })

  describe('a batch the site refuses as a whole', () => {
    const refused = (items: string[] = ['a']): Batch => ({
      id: same,
      items,
      plural: 'Routes',
      removes: [],
      async write() {
        throw new Error('invalid route')
      },
    })

    it('leaves no snapshot and no report', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider({remote: {other: 1}})}, async () => {
          await cmd.writePlannedBatch(refused())
        }),
      ).rejects.toThrow('invalid route')

      expect(warnings).toEqual([])
      expect(await snapshots()).toEqual([])
      expect(await lastSeenState()).toBeUndefined()
    })

    it('still snapshots and reports what an earlier step wrote', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider({remote: {first: 1}})}, async () => {
          await cmd.writePlannedBatch({...refused(['first']), async write() {}})
          await cmd.writePlannedBatch({...refused(), removes: ['first']})
        }),
      ).rejects.toThrow('invalid route')

      expect(await snapshots()).toHaveLength(1)
      expect(warnings[0]).toContain('Written: first. Restore point')
    })

    it('goes on when the push handles the refusal itself', async () => {
      const cmd = make()

      await cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}, async () => {
        await cmd.writePlannedBatch(refused()).catch(() => {})
      })

      expect(await lastSeenState()).toEqual({})
    })

    it('is not sent on a dry run', async () => {
      await expect(make({dryRun: true}).writePlannedBatch(refused())).resolves.toBeUndefined()
    })

    it('throws the site error outside an apply', async () => {
      await expect(make().writePlannedBatch(refused())).rejects.toThrow('invalid route')
    })
  })

  describe('writePlannedBatch()', () => {
    const changes: PushChange[] = [{id: 'a', status: 'changed'}, {id: 'b', status: 'unchanged'}]

    it('sends only what the site does not hold, by the preview, outside an apply', async () => {
      const cmd = make()
      cmd.previewChanges = changes
      const write = vi.fn(async () => {})

      await cmd.writePlannedBatch({id: same, items: ['a', 'b'], plural: 'Routes', removes: [], write})

      expect(write).toHaveBeenCalledWith(['a'])
      expect(logs).toEqual(['Routes: 1 unchanged'])
    })

    it('records what it sent, and keeps an edit made meanwhile to anything else out of the snapshot', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush(
          {
            beforeState: stateOf({'item-a': 0, 'item-b': 0, removed: 0}),
            changes: [{id: 'item-a', status: 'changed'}, {id: 'item-b', status: 'unchanged'}],
            dir: rootDir,
            failed,
            provider: provider({remote: {'item-a': 1, 'item-b': 'edited', added: 1}}),
          },
          async () => {
            await cmd.writePlannedBatch({id: (item) => `item-${item}`, items: ['a', 'b'], plural: 'Routes', removes: ['removed'], async write() {}})
            cmd.failedCount = 1
          },
        ),
      ).rejects.toThrow('1 failed.')

      expect(cmd.partialPush?.written).toEqual(['item-a'])
      const snapshot = await readSnapshot(rootDir, 'snippet', 'test')
      expect(snapshot.afterState).toEqual({'item-a': 1, 'item-b': 0})
    })
  })

  describe('writePlanned()', () => {
    it('writes one item after the other as a task list, titled by label', async () => {
      const cmd = make()

      const written = await cmd.writePlanned({id: (item) => `id-${item}`, items: ['a', 'b'], label: (item) => `"${item}"`, async write() {}})

      expect(written).toEqual(['id-a', 'id-b'])
      expect(titlesOf(0)).toEqual(['Push "a"', 'Push "b"'])
      expect(listrInstances[0]?.options).toEqual({concurrent: false, exitOnError: false, renderer: 'default'})
    })

    it('keeps the task list silent under --json', async () => {
      const cmd = make()
      vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)

      await cmd.writePlanned({id: same, items: ['a'], label: same, async write() {}})

      expect(vi.mocked(Listr).mock.lastCall?.[1]).toMatchObject({renderer: 'silent'})
    })

    it('fails each refused item with its reason, by label or id, and never writes it', async () => {
      const cmd = make()
      const write = vi.fn(async () => {})
      const refused = [{flag: '--force' as const, id: 'id-a', reason: 'the site would strip it'}]
      const batch = {id: (item: string) => `id-${item}`, items: ['a', 'b'], refused, write}

      expect(await cmd.writePlanned({...batch, label: (item) => `form ${item}`})).toEqual(['id-b'])
      expect(outputsOf(0)).toEqual(['Failed to push form a: the site would strip it', ''])
      expect(await cmd.writePlanned(batch)).toEqual(['id-b'])
      expect(warnings).toEqual(['  Failed to push id-a: the site would strip it'])
      expect(write).toHaveBeenCalledTimes(2)
      expect(cmd.failedCount).toBe(2)
    })

    it('reports a refused item even when the plan finds it unchanged', async () => {
      const cmd = make()
      cmd.previewChanges = [{id: 'a', status: 'unchanged'}]

      await cmd.writePlanned({id: same, items: ['a'], plural: 'Forms', refused: [{flag: '--force', id: 'a', reason: 'no'}], async write() {}})

      expect(warnings).toEqual(['  Failed to push a: no'])
      expect(logs).toEqual([])
    })

    it('keeps an edit made during the push to a refused item out of the snapshot', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush({beforeState: stateOf({a: 0, b: 0}), dir: rootDir, failed, provider: provider({remote: {a: 'edited', b: 1}})}, async () => {
          await cmd.writePlanned({id: same, items: ['a', 'b'], refused: [{flag: '--force', id: 'a', reason: 'no'}], async write() {}})
        }),
      ).rejects.toThrow('1 failed.')

      expect(await lastSeenState()).toEqual({a: 0, b: 1})
      expect(warnings).toEqual(['  Failed to push a: no'])
    })

    it('leaves the unchanged items out and counts them, but writes the alwaysWrite ones', async () => {
      const cmd = make()
      cmd.previewChanges = [{id: 'home', status: 'unchanged'}, {id: 'about', status: 'unchanged'}, {id: 'new', status: 'created'}]
      const items = ['home', 'about', 'new']

      expect(await cmd.writePlanned({alwaysWrite: isId('home'), id: same, items, plural: 'Pages', async write() {}})).toEqual(['home', 'new'])
      expect(logs).toEqual(['Pages: 1 unchanged'])
    })

    it('says nothing about unchanged items without a plural, nor when there are none', async () => {
      const cmd = make()
      cmd.previewChanges = [{id: 'a', status: 'unchanged'}, {id: 'b', status: 'changed'}]

      await cmd.writePlanned({id: same, items: ['a'], async write() {}})
      await cmd.writePlanned({id: same, items: ['b'], plural: 'Pages', async write() {}})
      cmd.skipUnchanged(['b'], same, 'Pages')

      expect(logs).toEqual([])
    })

    it('goes through every item on a dry run, unchanged ones included', async () => {
      const cmd = make({dryRun: true})
      cmd.previewChanges = [{id: 'a', status: 'unchanged'}]
      const write = vi.fn(async () => {})

      await cmd.writePlanned({id: same, items: ['a'], plural: 'Pages', write})

      expect(write).toHaveBeenCalledOnce()
      expect(logs).toEqual([])
    })

    it('does not list an item its write left out as written', async () => {
      const cmd = make()

      expect(await cmd.writePlanned({id: same, items: ['a', 'b'], write: async (item) => item !== 'a'})).toEqual(['b'])
    })

    it.each<{inSync: boolean; items: string[]; plan: Record<string, PushChange['status']>; refused?: string; why: string}>([
      {inSync: true, items: ['other'], plan: {other: 'unchanged'}, why: 'only unchanged items'},
      {inSync: true, items: ['home', 'other'], plan: {home: 'unchanged', other: 'unchanged'}, why: 'an unchanged alwaysWrite item'},
      {inSync: false, items: ['home', 'other'], plan: {home: 'changed', other: 'unchanged'}, why: 'a changed alwaysWrite item'},
      {inSync: true, items: ['other'], plan: {home: 'changed', other: 'unchanged'}, why: 'a change to an item it does not push'},
      {inSync: true, items: ['other', 'no'], plan: {no: 'changed', other: 'unchanged'}, refused: 'no', why: 'a refused change'},
      {inSync: false, items: ['other', 'unplanned'], plan: {other: 'unchanged'}, why: 'an item the plan does not know'},
    ])('is in sync ($inSync) with $why', async ({inSync, items, plan, refused}) => {
      const cmd = make()
      cmd.previewChanges = Object.entries(plan).map(([id, status]) => ({id, status}))

      await cmd.writePlanned({
        alwaysWrite: isId('home'),
        id: same,
        items,
        ...(refused !== undefined && {refused: [{flag: '--force', id: refused, reason: 'no'}]}),
        async write() {},
      })

      expect(cmd.inSync).toBe(inSync)
    })

    it('keeps an edit made during the push to an unchanged item out of the snapshot', async () => {
      const cmd = make()
      cmd.previewChanges = [{id: 'id-a', status: 'changed'}, {id: 'id-b', status: 'unchanged'}]

      await cmd.applyPush({beforeState: stateOf({'id-a': 0, 'id-b': 0}), dir: rootDir, failed, provider: provider({remote: {'id-a': 1, 'id-b': 'edited'}})}, async () => {
        await cmd.writePlanned({id: (item) => `id-${item}`, items: ['a', 'b'], async write() {}})
      })

      expect(await lastSeenState()).toEqual({'id-a': 1, 'id-b': 0})
    })
  })

  describe('writePlannedAll()', () => {
    it('writes nothing when every item is unchanged, and keeps an edit made meanwhile out of the baseline', async () => {
      const cmd = make()
      const write = vi.fn(async () => {})
      cmd.previewChanges = [{id: 'a', status: 'unchanged'}]

      await cmd.applyPush({beforeState: stateOf({a: 0}), dir: rootDir, failed, provider: provider({remote: {a: 'edited'}})}, async () => {
        expect(await cmd.writePlannedAll(write)).toBe(false)
      })

      expect(write).not.toHaveBeenCalled()
      expect(await lastSeenState()).toEqual({a: 0})
    })

    it('writes when an item changed, when forced, and when there is no plan', async () => {
      const cmd = make()
      const write = vi.fn(async () => {})
      expect(await cmd.writePlannedAll(write)).toBe(true)
      cmd.previewChanges = [{id: 'a', status: 'unchanged'}]
      expect(await cmd.writePlannedAll(write)).toBe(false)
      expect(await cmd.writePlannedAll(write, true)).toBe(true)
      cmd.previewChanges = [{id: 'a', status: 'unchanged'}, {id: 'b', status: 'changed'}]
      expect(await cmd.writePlannedAll(write)).toBe(true)

      expect(write).toHaveBeenCalledTimes(3)
    })

    it('records the changed items as written', async () => {
      const cmd = make()
      cmd.previewChanges = [{id: 'a', status: 'unchanged'}, {id: 'b', status: 'changed'}]

      await expect(
        cmd.applyPush({beforeState: undefined, dir: rootDir, failed, provider: provider()}, async () => {
          await cmd.writePlannedAll(async () => {})
          cmd.failedCount = 1
        }),
      ).rejects.toThrow('1 failed.')

      expect(cmd.partialPush?.written).toEqual(['b'])
    })
  })

  describe('the snapshot after the push', () => {
    it('stores what the push sent that the site cannot give back, here and on the site', async () => {
      const cmd = make()

      await cmd.applyPush({beforeState: stateOf({a: 0}), dir: rootDir, failed, provider: provider({payload: {css: 'x'}, remote: {a: 1}})}, async () => {})

      expect((await readSnapshot(rootDir, 'snippet', 'test')).payload).toEqual({css: 'x'})
      expect(post).toHaveBeenCalledWith('loopress/v1/snapshots', {after: {a: 1}, before: {a: 0}, payload: {css: 'x'}, resource: 'snippet'})
    })

    it('is not taken when only a refused item appeared on the site meanwhile', async () => {
      const cmd = make()

      await expect(
        cmd.applyPush({beforeState: stateOf({a: 0}), dir: rootDir, failed, provider: provider({remote: {a: 0, b: 1}})}, async () => {
          await cmd.writePlanned({
            id: same,
            items: ['b'],
            async write() {
              cmd.reportTaskFailure('b changed', new ChangedDuringPushError('b changed'))
            },
          })
        }),
      ).rejects.toThrow('1 failed.')

      expect(await snapshots()).toEqual([])
    })

    it('passes the warnings of the read on, a skipped file as left out', async () => {
      const cmd = make()
      const onRemote = (warn: (message: string) => void) => {
        warn('ACF is slow')
        warn('Skipping "a.json": bad JSON')
      }

      await cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider({onRemote})}, async () => {})

      expect(warnings).toEqual(['ACF is slow', 'Skipping "a.json": bad JSON'])
      expect(() => {
        cmd.failOnLeftOutFiles()
      }).toThrow('1 file left out because they could not be read: a.json.')
    })

    it('does not read the site again after a push that wrote nothing', async () => {
      const cmd = make()
      const onRemote = vi.fn<() => void>()
      cmd.countPush(0, 1)

      await cmd.applyPush({beforeState: stateOf({a: 0}), dir: rootDir, failed, provider: provider({onRemote, remote: {a: 'edited'}})}, async () => {})

      expect(onRemote).not.toHaveBeenCalled()
      expect(await lastSeenState()).toEqual({a: 0})
    })

    it('only warns when the state of a push that wrote nothing cannot be saved', async () => {
      const cmd = make()
      cmd.countPush(0, 1)
      writeFileSync(join(rootDir, '.loopress'), 'a file where the directory should be')

      await cmd.applyPush({beforeState: stateOf({}), dir: rootDir, failed, provider: provider()}, async () => {})

      expect(warnings).toEqual([expect.stringMatching(/^Could not save the state of this push: ENOTDIR/u)])
    })
  })

  describe('captureBeforePushState()', () => {
    it('passes the warnings of the read on', async () => {
      const cmd = make()

      await cmd.captureBeforePushState(provider({onRemote(warn) { warn('ACF is slow') }}), rootDir)

      expect(warnings).toEqual(['ACF is slow'])
    })

    it.each([false, true])('keeps both sides it compared, listing the changes on a dry run (%s)', async (dryRun) => {
      const cmd = make({dryRun, overwrite: true})
      expect(cmd.previewChanges).toEqual([])

      await cmd.captureBeforePushState(provider({local: {a: 1}, remote: {a: 0}}), rootDir)

      expect(cmd.previewStates).toEqual({local: stateOf({a: 1}), remote: stateOf({a: 0})})
      const site: unknown = expect.stringMatching(/^[0-9a-f]{16}$/u)
      expect(cmd.previewChanges).toEqual([{id: 'a', status: 'changed', ...(dryRun && {site})}])
      expect(logs).toEqual(dryRun ? ['[dry-run] changed: a'] : [])
    })

    it('drops an earlier comparison when the files cannot be compared any more', async () => {
      const cmd = make()
      await cmd.captureBeforePushState(provider({local: {a: 1}, remote: {a: 1}}), rootDir)

      const broken: ResourceStateProvider = {
        ...provider({remote: {a: 1}}),
        async local() {
          throw new Error('unreadable')
        },
      }
      await cmd.captureBeforePushState(broken, rootDir)

      expect(cmd.previewChanges).toEqual([])
    })

    it('checks only what the push writes on a dry run, and what it prunes', async () => {
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: [], state: stateOf({a: 0, b: 0})})
      const sides = provider({local: {a: 1, b: 1}, remote: {a: 'edited', b: 'edited', c: 'added', d: 'added'}})

      await make({dryRun: true}).captureBeforePushState(sides, rootDir, isId('b'))
      await make({dryRun: true}).captureBeforePushState(sides, rootDir, isId('b'), isId('c', 'd'))

      expect(warnings).toEqual([expect.stringContaining('would overwrite: b. '), expect.stringContaining('would overwrite: b, c, d. ')])
    })

    describe('against the newest observation', () => {
      const PULLED = '2026-01-01T10:00:00.000Z'

      async function pulledThenSnapshot(at: string) {
        vi.useFakeTimers({now: new Date(PULLED), toFake: ['Date']})
        await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['a'], state: stateOf({a: 'pulled'})})
        vi.setSystemTime(new Date(at))
        await writeSnapshot({afterState: stateOf({a: 'pushed'}), beforeState: new Map(), environment: 'test', resource: 'snippet', rootDir})
      }

      it('takes a snapshot newer than what this machine saw, for the items it writes', async () => {
        await pulledThenSnapshot('2026-01-01T10:00:01.000Z')

        await expect(make().captureBeforePushState(provider({local: {a: 'mine'}, remote: {a: 'pushed'}}), rootDir)).resolves.toBeDefined()
        await expect(make().captureBeforePushState(provider({local: {a: 'mine'}, remote: {a: 'pulled'}}), rootDir)).rejects.toThrow(
          'Changed on https://example.com outside Loopress since the last push (2026-01-01T10:00:01.000Z), this push would overwrite: a. ',
        )
      })

      it('keeps what this machine saw when the snapshot is not newer', async () => {
        await pulledThenSnapshot(PULLED)

        await expect(make().captureBeforePushState(provider({local: {a: 'mine'}, remote: {a: 'pulled'}}), rootDir)).resolves.toBeDefined()
        await expect(make().captureBeforePushState(provider({local: {a: 'mine'}, remote: {a: 'edited'}}), rootDir)).rejects.toThrow(
          `Changed on https://example.com outside Loopress since this machine last pulled or pushed (${PULLED}), this push would overwrite: a. ` +
            "Review with `lps diff --only snippet`, bring the site's version into your files, or pass --overwrite.",
        )
      })
    })

    it('shows what would be overwritten before asking', async () => {
      interactive.value = true
      prompts.confirm.mockImplementation(async () => {
        warnings.push('asked')
        return true
      })
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['a', 'b'], state: stateOf({a: 0, b: 0})})

      await make().captureBeforePushState(provider({local: {a: 1, b: 1}, remote: {a: 'edited', b: 'edited'}}), rootDir)

      expect(warnings).toEqual([expect.stringContaining('would overwrite: a, b. '), 'asked'])
    })

    it('names every item a prune would delete, from a push log that does not say when the last push was', async () => {
      const cmd = make({id: 'snippet:push'})
      cmd.wpClient = {get: async () => ({resources: [{changedOutside: true, resource: 'snippet:push'}]})}

      await expect(cmd.captureBeforePushState(provider({local: {a: 1}, remote: {a: 1, b: 1, c: 1}}), rootDir, undefined, () => true)).rejects.toThrow(
        'Snippets changed on https://example.com since the last push. This push would delete: b, c. Run `lps snippet pull`',
      )
    })
  })

  describe('skipFile()', () => {
    it('warns once per file, however many readers meet it', () => {
      const cmd = make()

      cmd.skipFile('Skipping "ab.json": bad JSON')
      cmd.skipFile('Skipping "ab.json": no title')
      cmd.skipFile('Not Skipping "ab.json"')

      expect(warnings).toEqual(['Skipping "ab.json": bad JSON', 'Not Skipping "ab.json"'])
      expect(() => {
        cmd.failOnLeftOutFiles()
      }).toThrow('2 files left out because they could not be read: ab.json, Not Skipping "ab.json".')
    })

    it('does not count a plain warning of a read as a left out file', async () => {
      const cmd = make()
      await cmd.captureBeforePushState(provider({onRemote(warn) { warn('ACF is slow') }}), rootDir)

      expect(() => {
        cmd.failOnLeftOutFiles()
      }).not.toThrow()
    })
  })

  describe('idsFromElsewhere()', () => {
    it('is false once this machine saw the resource there, even with no snapshot', async () => {
      await writeLastSeen(rootDir, 'snippet', 'test', {keys: ['1']})

      expect(await make().idsFromElsewhere('snippet')).toBe(false)
    })

    it('is false when the records cannot be read', async () => {
      // A directory in place of the record: EISDIR on every OS, where a file in its path is only ENOTDIR on POSIX.
      mkdirSync(join(rootDir, '.loopress', 'last-seen', 'snippet', 'test.json'), {recursive: true})

      expect(await make().idsFromElsewhere('snippet')).toBe(false)
    })
  })

  describe('init()', () => {
    it('refuses production before anything runs', async () => {
      vi.spyOn(LoopressCommand.prototype, 'init').mockResolvedValue()
      const cmd = make()
      cmd.siteConfig = {...SITE, name: 'production', type: 'production'}

      await expect(cmd.init()).rejects.toThrow(/production.*--yes/u)
    })
  })

  describe('finally()', () => {
    async function finish(options: {dryRun?: boolean; error?: Error; exclude: string[]}) {
      activateExclusions({config: {environments: {test: {exclude: options.exclude}}}, cwd: rootDir, envName: 'test', honors: true})
      try {
        withoutExcluded(rootDir, ['b.json', 'a.json'], same)
        await make({dryRun: options.dryRun ?? false}).finally(options.error)
      } finally {
        activateExclusions({config: {}, cwd: rootDir, envName: 'test', honors: false})
      }
    }

    it('lists what the environment holds back', async () => {
      await finish({exclude: ['a.json', 'b.json']})
      await finish({dryRun: true, exclude: ['a.json']})

      expect(logs).toEqual(['Held back from test (exclude in loopress.json): a.json, b.json', '[dry-run] Held back from test (exclude in loopress.json): a.json'])
    })

    it('says nothing when nothing is held back, or when the push failed', async () => {
      await finish({exclude: []})
      await finish({error: new Error('boom'), exclude: ['a.json']})

      expect(logs).toEqual([])
    })
  })

  describe('inside `lps push`', () => {
    it('counts the steps that had nothing to push', async () => {
      const collector = startDeploymentCollector()
      const inSync = make()
      inSync.countPush(0, 1)
      const wrote = make()
      wrote.countPush(1, 1)

      await inSync.recordSuccess()
      await wrote.recordSuccess()
      await make().recordSuccess()

      expect(collector.inSync).toBe(1)
    })

    it('stops counting once the run is over', async () => {
      const collector = startDeploymentCollector()
      stopDeploymentCollector()
      const cmd = make()
      cmd.countPush(0, 1)

      await cmd.recordSuccess()

      expect(collector.inSync).toBe(0)
    })

    it('keeps the plugins of the plugin step when a later step ends', async () => {
      const collector = startDeploymentCollector()
      const plugins = make({id: 'plugin:push'})
      plugins.localConfig = {plugins: {akismet: '5.3.3'}}

      await plugins.recordDeployment('success')
      await make({id: 'theme:push'}).recordDeployment('success')

      expect(collector.plugins).toEqual([{active: true, slug: 'akismet', version: '5.3.3'}])
    })
  })

  it('counts items a step refuses outside an apply', () => {
    const cmd = make()

    cmd.refuseInApply(['a', 'b'])

    expect(cmd.failedCount).toBe(2)
  })

  it('is not in sync before it compared anything, nor once anything was written', () => {
    const cmd = make()
    expect(cmd.inSync).toBe(false)
    cmd.countPush(0)
    expect(cmd.inSync).toBe(false)

    cmd.countPush(1, 1)
    cmd.countPush(0, 1)

    expect(cmd.inSync).toBe(false)
  })

  it('adds the partial result to the JSON error only when the push stopped partway', () => {
    const cmd = make()
    expect(cmd.toErrorJson(new Error('boom'))).not.toHaveProperty('partialPush')

    cmd.partialPush = {failed: ['a'], restorePoint: null, written: []}

    expect(cmd.toErrorJson(new Error('boom'))).toMatchObject({error: expect.anything() as unknown, partialPush: {failed: ['a'], restorePoint: null, written: []}})
  })

  it('gives the reason of a failed item in the JSON error, whether it ran in a task list or not', async () => {
    const cmd = make()
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)
    const batch = (item: string, label?: () => string): PushBatch<string> => ({
      id: same,
      items: [item],
      ...(label && {label}),
      write: async (_item, task) => cmd.reportTaskFailure(`Failed to push ${item}: the site refused it`, new Error('refused'), task),
    })

    await cmd.writePlanned(batch('a', () => 'a'))
    const task = {output: ''}
    expect(() => cmd.reportTaskFailure('Failed to push b: too large', new Error('too large'), task)).toThrow('too large')

    expect(task.output).toBe('Failed to push b: too large')
    expect(cmd.toErrorJson(new Error('2 failed.'))).toMatchObject({
      warnings: expect.arrayContaining(['Failed to push a: the site refused it', 'Failed to push b: too large']) as unknown,
    })
  })

  it('warns about links to another environment, marked on a dry run', () => {
    const items = [{id: 'about', value: 'https://staging.example.com/x'}]
    for (const dryRun of [false, true]) {
      const cmd = make({dryRun})
      cmd.projectEnvironments = [SITE, {...SITE, name: 'staging', url: 'https://staging.example.com'}]
      cmd.warnEnvironmentUrls(items)
    }

    expect(warnings).toEqual([expect.stringMatching(/^about links to the "staging"/u), expect.stringMatching(/^\[dry-run\] about links to the "staging"/u)])
  })

  it('adds a `Would push` line only when there is no preview', () => {
    const cmd = make({dryRun: true})
    const task = {output: ''}
    cmd.previewChanges = [{id: 'a', status: 'changed'}]
    cmd.wouldPush('a', task)
    expect(task.output).toBe('')

    cmd.previewChanges = []
    cmd.wouldPush('a', task)
    expect(task.output).toBe('[dry-run] Would push: a')
    expect(() => {
      cmd.wouldPush('a')
    }).not.toThrow()
  })

  it('names the error of a write that found its item changed', () => {
    expect(String(new ChangedDuringPushError('a changed'))).toBe('ChangedDuringPushError: a changed')
  })
})
