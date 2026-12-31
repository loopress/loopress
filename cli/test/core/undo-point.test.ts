import {mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLastSeen, writeLastSeen} from '../../src/adapters/state/last-seen.js'
import {listSnapshots, readSnapshot, type Snapshot, writeSnapshot} from '../../src/adapters/state/snapshot-store.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {type PushBatch, PushCommand} from '../../src/core/push-command.js'
import {type ResourceStateProvider} from '../../src/core/resource-state.js'
import {makeEnv} from '../helpers/project-fixtures.js'

// The snapshot saved before a push's first write: what is on disk while the push writes, and what is
// left of it once the push ended, whichever way.

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../helpers/listr.js')
  return createListrMock()
})

type Batch = {id: (item: string) => string; items: string[]; plural: string; removes: string[]; write: (items: string[]) => Promise<void>}
type Exposed = {
  applyPush(options: {beforeState: ResourceState | undefined; dir: string; failed: (count: number) => string; provider: ResourceStateProvider}, writes: () => Promise<void>): Promise<void>
  batchMayHaveLanded: boolean
  captureBeforePushState(provider: ResourceStateProvider, dir: string, writes?: (id: string) => boolean, prunes?: (id: string) => boolean): Promise<ResourceState | undefined>
  idsFromElsewhere(resource: string): Promise<boolean>
  partialPush?: {restorePoint: null | string}
  rollbackOf: string | undefined
  saveBeforeWriting(ids: string[] | undefined): Promise<void>
  writePlanned(batch: PushBatch<string>): Promise<string[]>
  writePlannedAll(write: () => Promise<void>, force?: boolean): Promise<boolean>
  writePlannedBatch(batch: Batch): Promise<void>
}

class TestPush extends PushCommand {
  async run(): Promise<void> {}
}

type State = Record<string, unknown>
const same = (id: string): string => id
const failed = (count: number): string => `${count} failed.`

describe('the undo point of a push', () => {
  let rootDir: string
  let site: State
  let warnings: string[]
  // Reads of the site that fail, from the next one on.
  let readsDown: number
  let post: ReturnType<typeof vi.fn>

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-undo-point-'))
    site = {a: 1, b: 1, c: 1}
    warnings = []
    readsDown = 0
    post = vi.fn(async () => ({}))
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  function make(flags: {dryRun?: boolean; overwrite?: boolean; rollbackOf?: string} = {}): Exposed {
    const cmd = new TestPush([], {} as never)
    Object.assign(cmd, {
      dryRun: false,
      localConfig: {rootDir},
      overwrite: false,
      async recordSuccess() {/* tested on its own */},
      siteConfig: makeEnv('staging', 'https://example.com'),
      wpClient: {post},
      ...flags,
    })
    vi.spyOn(cmd, 'log').mockImplementation(() => {/* silent */})
    vi.spyOn(cmd, 'warn').mockImplementation((input) => {
      warnings.push(String(input))
      return input
    })
    return cmd as unknown as Exposed
  }

  const provider = (local: State, extra: Partial<ResourceStateProvider> = {}): ResourceStateProvider => ({
    dirKind: 'snippet',
    local: async () => new Map(Object.entries(local)),
    async remote() {
      if (readsDown > 0) {
        readsDown--
        throw new Error('site down')
      }

      return new Map(Object.entries(site))
    },
    resource: 'snippet',
    title: 'Snippets',
    ...extra,
  })

  const snapshots = async (): Promise<Snapshot[]> => {
    const list = await listSnapshots(rootDir, 'snippet', 'staging')
    return Promise.all(list.map(async ({id}) => readSnapshot(rootDir, 'snippet', 'staging', id)))
  }

  // One push of `local`, item by item, `during` run with what is on disk at each write.
  async function push(cmd: Exposed, local: State, during: (id: string) => Promise<void> | void = () => {/* writes */}): Promise<void> {
    const source = provider(local)
    const beforeState = await cmd.captureBeforePushState(source, rootDir)
    await cmd.applyPush({beforeState, dir: rootDir, failed, provider: source}, async () => {
      await cmd.writePlanned({
        id: same,
        items: Object.keys(local),
        async write(id) {
          await during(id)
          site[id] = local[id]
        },
      })
    })
  }

  it('is on disk before the first write, with what the push is about to write, and nothing on the site', async () => {
    const seen: Snapshot[][] = []

    await push(make(), {a: 2, b: 2, c: 1}, async () => {
      seen.push(await snapshots())
      expect(post).not.toHaveBeenCalled()
    })

    // The same one for both writes.
    expect(seen).toHaveLength(2)
    for (const [snapshot, ...others] of seen) {
      expect(others).toEqual([])
      expect(snapshot).toMatchObject({afterState: {a: 1, b: 1, c: 1}, beforeState: {a: 1, b: 1, c: 1}, unfinished: {planned: {a: 2, b: 2}, writes: ['a', 'b']}})
      expect(snapshot?.unfinished?.readAt?.localeCompare(snapshot.createdAt)).toBeLessThanOrEqual(0)
    }
  })

  it('is completed in place once the push ended', async () => {
    await push(make(), {a: 2, b: 2})

    const [snapshot, ...others] = await snapshots()
    expect(others).toEqual([])
    expect(snapshot).toMatchObject({afterState: {a: 2, b: 2, c: 1}, beforeState: {a: 1, b: 1, c: 1}})
    expect(snapshot).not.toHaveProperty('unfinished')
  })

  it('stays when the site cannot be read after the writes, and says so', async () => {
    const cmd = make()
    await push(cmd, {a: 2}, () => {
      readsDown = 2
    })

    const id = (await listSnapshots(rootDir, 'snippet', 'staging'))[0]?.id
    expect(await snapshots()).toMatchObject([{beforeState: {a: 1, b: 1, c: 1}, unfinished: {writes: ['a']}}])
    expect(warnings).toEqual([`Could not complete the rollback snapshot of this push: site down. The one saved before its first write is kept: ${id}.`])
  })

  it('is the restore point a push that failed partway names, when the site cannot be read after it', async () => {
    const cmd = make()
    await expect(
      push(cmd, {a: 2, b: 2}, (id) => {
        if (id === 'a') return
        readsDown = 2
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')

    const id = (await listSnapshots(rootDir, 'snippet', 'staging'))[0]?.id
    expect(cmd.partialPush?.restorePoint).toBe(id)
  })

  describe('leaves nothing behind, and every earlier snapshot, after', () => {
    beforeEach(async () => {
      for (let index = 0; index < 10; index++) {
        // eslint-disable-next-line no-await-in-loop -- in order
        await writeSnapshot({afterState: new Map([['a', index + 1]]), beforeState: new Map([['a', index]]), environment: 'staging', resource: 'snippet', rootDir})
      }

      // Older than the last push of this machine, so the check compares with `a: 1` everywhere.
      await writeLastSeen(rootDir, 'snippet', 'staging', {keys: ['a', 'b', 'c'], state: new Map(Object.entries(site))})
    })

    // How many are left, the oldest one's value, and the unfinished ones.
    const left = async () => {
      const list = await snapshots()
      return [list.length, list.at(-1)?.beforeState.a, list.filter((snapshot) => snapshot.unfinished).length]
    }

    it('a push with nothing to push', async () => {
      await push(make(), {a: 1, b: 1})
      expect(await left()).toEqual([10, 0, 0])
    })

    it('a dry run', async () => {
      await push(make({dryRun: true}), {a: 2})
      expect(await left()).toEqual([10, 0, 0])
    })

    it('a push refused for an outside change', async () => {
      site.a = 'edited'
      await expect(push(make(), {a: 2})).rejects.toThrow('outside Loopress')
      expect(await left()).toEqual([10, 0, 0])
    })

    it('a push whose every write failed', async () => {
      await expect(
        push(make(), {a: 2}, () => {
          throw new Error('refused')
        }),
      ).rejects.toThrow('refused')
      expect(await left()).toEqual([10, 0, 0])
    })

    it('a batch the site refused', async () => {
      const cmd = make()
      const source = provider({a: 2})
      const beforeState = await cmd.captureBeforePushState(source, rootDir)
      await expect(
        cmd.applyPush({beforeState, dir: rootDir, failed, provider: source}, async () => {
          await cmd.writePlannedBatch({
            id: same,
            items: ['a'],
            plural: 'Hooks',
            removes: [],
            async write() {
              throw new Error('invalid')
            },
          })
        }),
      ).rejects.toThrow('invalid')
      expect(await left()).toEqual([10, 0, 0])
    })
  })

  it('takes the place of the oldest of 10 only once the push landed', async () => {
    for (let index = 0; index < 10; index++) {
      // eslint-disable-next-line no-await-in-loop -- in order
      await writeSnapshot({afterState: new Map(Object.entries(site)), beforeState: new Map([['a', index]]), environment: 'staging', resource: 'snippet', rootDir})
    }

    await push(make(), {a: 2})

    const list = await snapshots()
    expect(list).toHaveLength(10)
    expect(list.at(-1)?.beforeState).toEqual({a: 1})
    expect(list[0]?.beforeState).toEqual({a: 1, b: 1, c: 1})
  })

  it('names what a batch writes and removes, and is completed when the batch failed after it landed', async () => {
    const cmd = make()
    const source = provider({a: 2, b: 1})
    const beforeState = await cmd.captureBeforePushState(source, rootDir)
    let saved: Snapshot[] = []

    await expect(
      cmd.applyPush({beforeState, dir: rootDir, failed, provider: source}, async () => {
        await cmd.writePlannedBatch({
          id: same,
          items: ['a', 'b'],
          plural: 'Hooks',
          removes: ['c'],
          async write() {
            saved = await snapshots()
            site = {a: 2, b: 1}
            cmd.batchMayHaveLanded = true
            throw new Error('timeout')
          },
        })
      }),
    ).rejects.toThrow('timeout')

    expect(saved).toMatchObject([{unfinished: {planned: {a: 2}, writes: ['c', 'a']}}])
    const [snapshot, ...others] = await snapshots()
    expect(others).toEqual([])
    expect(snapshot).toMatchObject({afterState: {a: 2, b: 1}, beforeState: {a: 1, b: 1, c: 1}})
    expect(snapshot).not.toHaveProperty('unfinished')
  })

  it('names no item for a write that can touch any of them, and all of them after a later step', async () => {
    const cmd = make()
    const source = provider({a: 2})
    const beforeState = await cmd.captureBeforePushState(source, rootDir)
    const saved: Array<Snapshot['unfinished']> = []
    const note = async () => {
      const list = await snapshots()
      saved.push(...list.map((snapshot) => snapshot.unfinished))
    }

    await cmd.applyPush({beforeState, dir: rootDir, failed, provider: source}, async () => {
      await cmd.writePlanned({id: same, items: ['a'], write: note})
      await cmd.saveBeforeWriting(['b'])
      await note()
      await cmd.writePlannedAll(note)
      site.a = 2
    })

    const readAt: unknown = expect.any(String)
    expect(saved).toEqual([{planned: {a: 2}, readAt, writes: ['a']}, {planned: {a: 2}, readAt, writes: ['a', 'b']}, {planned: {a: 2}, readAt}])
    expect(await snapshots()).toHaveLength(1)
  })

  describe('that cannot be saved', () => {
    beforeEach(() => {
      writeFileSync(join(rootDir, '.loopress'), 'a file where the directory should be')
    })

    it('stops the push before any write, with no read of the site after it', async () => {
      const cmd = make()
      const write = vi.fn<(id: string) => void>()
      const source = provider({a: 2})
      const remote = vi.spyOn(source, 'remote')
      const beforeState = new Map(Object.entries(site))

      await expect(
        cmd.applyPush({beforeState, dir: rootDir, failed, provider: source}, async () => {
          await cmd.writePlanned({id: same, items: ['a'], async write(id) { write(id) }})
        }),
      ).rejects.toThrow(/^Could not save the undo point of this push, so it stopped before writing: ENOTDIR.*pass --overwrite/u)

      expect(write).not.toHaveBeenCalled()
      expect(remote).not.toHaveBeenCalled()
    })

    it('only warns with --overwrite', async () => {
      await push(make({overwrite: true}), {a: 2})

      expect(site.a).toBe(2)
      expect(warnings[0]).toMatch(/^Could not save the undo point of this push, going on without it: ENOTDIR/u)
    })
  })

  it('says which snapshot a rollback was restoring', async () => {
    let saved: Snapshot[] = []
    await push(make({overwrite: true, rollbackOf: '42'}), {a: 2}, async () => {
      saved = await snapshots()
    })

    expect(saved).toMatchObject([{unfinished: {rollbackOf: '42'}}])
  })

  it('keeps what was recorded of the items a rollback did not restore, when the resource only reads the ones it tracks', async () => {
    await writeLastSeen(rootDir, 'snippet', 'staging', {keys: ['a', 'b'], state: new Map([['a', 0], ['b', 1]])})
    const cmd = make({overwrite: true, rollbackOf: '42'})
    const readTracked = async () => new Map([['a', site.a]])
    const source = provider({a: 2}, {readsTrackedOnly: true, remote: readTracked})
    const beforeState = await cmd.captureBeforePushState(source, rootDir)

    await cmd.applyPush({beforeState, dir: rootDir, failed, provider: source}, async () => {
      await cmd.writePlanned({id: same, items: ['a'], async write() { site.a = 2 }})
    })

    const seen = await readLastSeen(rootDir, 'snippet', 'staging')
    expect(Object.fromEntries(seen?.state ?? [])).toEqual({a: 2, b: 1})
    expect(seen?.keys).toEqual(new Set(['a', 'b']))
  })

  describe('of a resource that only reads what it tracks, without some of its items', () => {
    type Saved = {after: State; before?: State; createdAt: string}
    const tracked = {readsTrackedOnly: true} as const

    const seen = async (entries: State) => writeLastSeen(rootDir, 'snippet', 'staging', {keys: Object.keys(entries), state: new Map(Object.entries(entries))})

    const save = async (after: State) => {
      await writeSnapshot({afterState: new Map(Object.entries(after)), beforeState: new Map(), environment: 'staging', resource: 'snippet', rootDir})
      await new Promise((resolve) => {
        setTimeout(resolve, 5)
      })
    }

    async function next(local: State, onSite: Error | Saved[] = [], {unreadable, writes = () => true}: {unreadable?: number; writes?: (id: string) => boolean} = {}): Promise<string[]> {
      const reads: string[] = []
      const cmd = make()
      const get = async (route: string) => {
        reads.push(route)
        if (onSite instanceof Error) throw onSite
        const id = /snapshots\/(\d+)$/u.exec(route)?.[1]
        if (id === undefined) return {snapshots: onSite.map(({createdAt}, index) => ({createdAt, id: index}))}
        if (Number(id) === unreadable) throw new Error('site down')
        const {after, before = {}, createdAt} = onSite.at(Number(id)) ?? {after: {}, createdAt: ''}
        return {after, before, createdAt, id: Number(id), resource: 'snippet'}
      }

      Object.assign(cmd, {wpClient: {get, post}})
      await cmd.captureBeforePushState(provider(local, tracked), rootDir, writes)
      return reads
    }

    it('takes them from the older snapshots of the site, newest first', async () => {
      site = {a: 1, b: 2, c: 3}
      const history = [
        {after: {a: 1}, createdAt: '2026-01-03 00:00:00'},
        {after: {b: 2}, createdAt: '2026-01-02 00:00:00'},
        {after: {b: 1, c: 3}, createdAt: '2026-01-01 00:00:00'},
      ]

      await expect(next({a: 4, b: 4, c: 4}, history)).resolves.toBeDefined()
      site.b = 1
      await expect(next({a: 4, b: 4, c: 4}, history)).rejects.toThrow('this push would overwrite: b.')
    })

    it('reads no further than the snapshot that holds the last missing item', async () => {
      site = {a: 1, b: 1}
      const history = [
        {after: {a: 1}, createdAt: '2026-01-03 00:00:00'},
        {after: {b: 1}, createdAt: '2026-01-02 00:00:00'},
        {after: {b: 1}, createdAt: '2026-01-01 00:00:00'},
      ]
      // The latest is read once for the baseline, then once more while completing it.
      const reads = await next({a: 4, b: 4}, history)
      expect(reads.filter((route) => route.endsWith('/2'))).toEqual([])

      // Nothing is missing: the latest is the only one read.
      const complete = await next({a: 4, b: 4}, [{after: {a: 1, b: 1}, createdAt: '2026-01-03 00:00:00'}])
      expect(complete.filter((route) => route.endsWith('/0'))).toHaveLength(1)
    })

    it('takes what was recorded in the very second of an older site snapshot', async () => {
      vi.useFakeTimers({now: new Date('2026-01-02T10:00:00.000Z'), toFake: ['Date']})
      try {
        await seen({b: 1})
        const history = [
          {after: {a: 1}, createdAt: '2026-01-05 00:00:00'},
          {after: {b: 0}, createdAt: '2026-01-02 10:00:00'},
        ]

        await expect(next({a: 4, b: 4}, history)).resolves.toBeDefined()
      } finally {
        vi.useRealTimers()
      }
    })

    it('takes them from the snapshots of this machine when the site has none', async () => {
      await save({a: 1, b: 1, c: 1})
      await save({a: 1})

      await expect(next({a: 4, b: 4, c: 4})).resolves.toBeDefined()
      site.c = 2
      await expect(next({a: 4, b: 4, c: 4})).rejects.toThrow('this push would overwrite: c.')
    })

    it('reads the snapshots of the site and of this machine newest first', async () => {
      // The upload of this push failed: only this machine has its snapshot.
      await save({b: 1})
      await save({a: 1})
      const history = [{after: {a: 1}, createdAt: '2099-01-01 00:00:00'}, {after: {b: 0}, createdAt: '2026-01-01 00:00:00'}]

      await expect(next({a: 4, b: 4}, history)).resolves.toBeDefined()
      site.b = 0
      await expect(next({a: 4, b: 4}, history)).rejects.toThrow('this push would overwrite: b.')
    })

    it('refuses the push when a snapshot it needs cannot be read, rather than use an older one', async () => {
      const history = [
        {after: {a: 1}, createdAt: '2026-01-03 00:00:00'},
        {after: {b: 2}, createdAt: '2026-01-02 00:00:00'},
        {after: {b: 1}, createdAt: '2026-01-01 00:00:00'},
      ]

      await expect(next({a: 4, b: 4}, history, {unreadable: 1})).rejects.toThrow('outside Loopress: site down. Retry, or pass --overwrite.')
    })

    it('refuses the push when the site does not list its snapshots, rather than use those of this machine', async () => {
      await save({a: 1, b: 1})
      await save({a: 1})

      await expect(next({a: 4, b: 4}, new Error('site down'))).rejects.toThrow('outside Loopress: site down. Retry, or pass --overwrite.')
      // A plugin without the routes has nothing more to say.
      const noRoute = new Error('no route', {cause: {response: {body: '{}', statusCode: 404}}})
      await expect(next({a: 4, b: 4}, noRoute)).resolves.toBeDefined()
    })

    it('refuses the push when a snapshot of this machine is damaged, rather than use an older one', async () => {
      await save({a: 1, b: 1})
      await save({a: 1, b: 2})
      const dir = join(rootDir, '.loopress', 'snapshots', 'snippet', 'staging')
      const damaged = readdirSync(dir).toSorted((a, b) => a.localeCompare(b)).at(-1) ?? ''
      await save({a: 1})
      writeFileSync(join(dir, damaged), '{')

      await expect(next({a: 4, b: 4})).rejects.toThrow(`${damaged} cannot be read, it is damaged`)
    })

    it('needs no snapshot for an item this push does not write', async () => {
      const history = [
        {after: {a: 1}, createdAt: '2026-01-03 00:00:00'},
        {after: {b: 1}, createdAt: '2026-01-02 00:00:00'},
      ]

      await expect(next({a: 4, b: 4}, history, {unreadable: 1, writes: (id) => id === 'a'})).resolves.toBeDefined()
    })

    it('takes no older value of an item a later push removed', async () => {
      site = {a: 1, b: 1}
      const history = [
        {after: {a: 1}, createdAt: '2026-01-03 00:00:00'},
        {after: {}, before: {b: 1}, createdAt: '2026-01-02 00:00:00'},
        {after: {b: 1}, createdAt: '2026-01-01 00:00:00'},
      ]

      await expect(next({a: 4, b: 4}, history)).rejects.toThrow('this push would overwrite: b.')
    })

    it('prefers what this machine saw after the older snapshot', async () => {
      await save({a: 1, b: 0, c: 1})
      await seen({b: 1})
      await new Promise((resolve) => {
        setTimeout(resolve, 5)
      })
      await save({a: 1})

      await expect(next({a: 4, b: 4, c: 4})).resolves.toBeDefined()
    })

    it('prefers a site snapshot newer than what this machine saw, its date read as UTC', async () => {
      await seen({b: 0})
      // Two days on, so the latest one is the baseline.
      const later = new Date(Date.now() + 172_800_000).toISOString().slice(0, 19).replace('T', ' ')

      await expect(next({a: 4, b: 4}, [{after: {a: 1}, createdAt: later}, {after: {b: 1}, createdAt: later}])).resolves.toBeDefined()
    })

    it('takes what this machine saw when no snapshot holds the item', async () => {
      await seen({b: 1})
      await new Promise((resolve) => {
        setTimeout(resolve, 5)
      })
      await save({a: 1})

      await expect(next({a: 4, b: 4})).resolves.toBeDefined()
    })

    it('still refuses an item nothing ever recorded', async () => {
      await save({a: 1})

      await expect(next({a: 4, b: 4})).rejects.toThrow('this push would overwrite: b.')
    })
  })

  describe('older or narrower than the last-seen record', () => {
    const unfinished = async () =>
      writeSnapshot({
        afterState: new Map([['a', 1]]),
        beforeState: new Map([['a', 1]]),
        environment: 'staging',
        resource: 'snippet',
        rootDir,
        unfinished: {planned: {a: 2}, writes: ['a']},
      })

    const seen = async (entries: State) => writeLastSeen(rootDir, 'snippet', 'staging', {keys: Object.keys(entries), state: new Map(Object.entries(entries))})

    async function next(local: State, extra: Partial<ResourceStateProvider> = {}, prunes = false): Promise<void> {
      await make().captureBeforePushState(provider(local, extra), rootDir, () => true, prunes ? () => true : undefined)
    }

    it('does not let an older cut push excuse a removal the newer record refuses', async () => {
      await unfinished()
      await new Promise((resolve) => {
        setTimeout(resolve, 5)
      })
      await seen({a: 1, b: 1, c: 1})
      site.a = 2

      await expect(next({b: 1, c: 1}, {}, true)).rejects.toThrow('outside Loopress')
    })

    // The push read the site, a pull recorded it, then the push saved its undo point and was cut.
    async function pulledBeforeUndoPoint(): Promise<void> {
      const readAt = new Date(Date.now() - 1000).toISOString()
      await seen({a: 1, b: 3, c: 1})
      await writeSnapshot({
        afterState: new Map(Object.entries({a: 1, b: 1, c: 1})),
        beforeState: new Map(Object.entries({a: 1, b: 1, c: 1})),
        environment: 'staging',
        resource: 'snippet',
        rootDir,
        unfinished: {planned: {a: 2, b: 2}, readAt, writes: ['a', 'b']},
      })
    }

    it('sees an edit made after a pull that is newer than what the cut push read', async () => {
      await pulledBeforeUndoPoint()
      site = {a: 2, b: 1, c: 1}

      await expect(next({a: 4, b: 4})).rejects.toThrow(/outside Loopress since this machine last pulled or pushed \(\S+\), this push would overwrite: b\./u)
    })

    it('still takes what the cut push wrote after that pull for its own', async () => {
      await pulledBeforeUndoPoint()
      site = {a: 2, b: 3, c: 1}

      await expect(next({a: 4, b: 4})).resolves.toBeUndefined()
    })

    it('keeps what was recorded of the items a cut rollback never read', async () => {
      await seen({a: 1, b: 1})
      await unfinished()
      site = {a: 2, b: 1}

      await expect(next({a: 3, b: 3}, {readsTrackedOnly: true})).resolves.toBeUndefined()
    })
  })

  describe('left by a push that was cut', () => {
    // `a` landed, `b` did not.
    beforeEach(async () => {
      await writeLastSeen(rootDir, 'snippet', 'staging', {keys: ['a', 'b', 'c'], state: new Map(Object.entries(site))})
      await writeSnapshot({
        afterState: new Map(Object.entries(site)),
        beforeState: new Map(Object.entries(site)),
        environment: 'staging',
        resource: 'snippet',
        rootDir,
        unfinished: {planned: {a: 2, b: 2}, writes: ['a', 'b']},
      })
      site.a = 2
    })

    it('does not make the next push take its writes for an outside change', async () => {
      await push(make(), {a: 3, b: 3})
      expect(site).toEqual({a: 3, b: 3, c: 1})
    })

    it('wins over a last-seen record of the same millisecond', async () => {
      const [{createdAt}] = (await snapshots()) as [Snapshot]
      vi.useFakeTimers({now: new Date(createdAt), toFake: ['Date']})
      try {
        await writeLastSeen(rootDir, 'snippet', 'staging', {keys: ['a', 'b', 'c'], state: new Map([...Object.entries(site), ['a', 1]])})
        await push(make(), {a: 3, b: 3})
      } finally {
        vi.useRealTimers()
      }

      expect(site).toEqual({a: 3, b: 3, c: 1})
    })

    it('still lets the next push see an edit made since, and names the push that was cut', async () => {
      site.b = 'edited'
      await expect(push(make(), {a: 3, b: 3})).rejects.toThrow(/outside Loopress since the push of \S+, which did not finish, this push would overwrite: b\./u)
    })

    it('does not count as a push that verified the ids of the project', async () => {
      rmSync(join(rootDir, '.loopress', 'last-seen'), {force: true, recursive: true})
      expect(await make().idsFromElsewhere('snippet')).toBe(true)
    })
  })
})
