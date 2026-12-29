import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import pMap from 'p-map'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {listSnapshots, readSnapshot, recordToState, stateToRecord, writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'

// Snapshot ids are millisecond timestamps; a couple of tests need two distinct ones to assert
// ordering, so this nudges the clock forward between writes.
async function wait(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
}

describe('snapshot-store', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-snapshot-store-'))
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  it('round-trips a ResourceState through stateToRecord/recordToState', () => {
    // Built out of insertion order, on purpose: two snapshots of an equivalent Map must
    // serialize identically regardless of iteration order.
    const state = new Map<string, unknown>([['1', {name: 'a'}], ['2', {name: 'b'}]])

    const record = stateToRecord(state)

    expect(Object.keys(record)).toEqual(['1', '2'])
    expect(recordToState(record)).toEqual(state)
  })

  it('writes a snapshot readable back with the same before/after state', async () => {
    const beforeState = new Map<string, unknown>([['7', {name: 'old'}]])
    const afterState = new Map<string, unknown>([['7', {name: 'new'}]])

    const id = await writeSnapshot({afterState, beforeState, environment: 'staging', resource: 'snippet', rootDir})

    const snapshot = await readSnapshot(rootDir, 'snippet', 'staging', id)
    expect(snapshot.id).toBe(id)
    expect(snapshot.environment).toBe('staging')
    expect(snapshot.beforeState).toEqual({7: {name: 'old'}})
    expect(snapshot.afterState).toEqual({7: {name: 'new'}})
  })

  it('makes .loopress/ ignore itself in git, without overwriting an existing .gitignore there', async () => {
    const base = {afterState: new Map(), beforeState: new Map(), environment: 'local', resource: 'snippet'}
    await writeSnapshot({...base, rootDir})
    expect(readFileSync(join(rootDir, '.loopress', '.gitignore'), 'utf8')).toMatch(/^\*$/mu)

    const other = mkdtempSync(join(tmpdir(), 'lps-snapshot-store-own-ignore-'))
    try {
      mkdirSync(join(other, '.loopress'))
      writeFileSync(join(other, '.loopress', '.gitignore'), 'snapshots/\n')
      await writeSnapshot({...base, rootDir: other})
      expect(readFileSync(join(other, '.loopress', '.gitignore'), 'utf8')).toBe('snapshots/\n')
    } finally {
      rmSync(other, {force: true, recursive: true})
    }
  })

  it('reads a snapshot written by a released CLI, from before unfinished ones existed', async () => {
    const dir = join(rootDir, '.loopress', 'snapshots', 'option', 'staging')
    mkdirSync(dir, {recursive: true})
    const old = {afterState: {blogname: {value: 'new'}}, beforeState: {blogname: {value: 'old'}}, createdAt: '2026-06-01T00:00:00.000Z', environment: 'staging', resource: 'option'}
    writeFileSync(join(dir, '1780272000000.json'), JSON.stringify(old))

    expect(await readSnapshot(rootDir, 'option', 'staging')).toEqual({...old, id: '1780272000000'})
    expect(await listSnapshots(rootDir, 'option', 'staging')).toEqual([{createdAt: old.createdAt, environment: 'staging', id: '1780272000000', resource: 'option'}])
  })

  it('replaces an unfinished snapshot before pruning, and an unfinished one prunes nothing', async () => {
    const base = {afterState: new Map(), environment: 'staging', resource: 'snippet', retain: 2, rootDir}
    const kept = [await writeSnapshot({...base, beforeState: new Map([['a', 1]])}), await writeSnapshot({...base, beforeState: new Map([['a', 2]])})]
    const pending = await writeSnapshot({...base, beforeState: new Map([['a', 3]]), unfinished: {planned: {}}})
    expect((await listSnapshots(rootDir, 'snippet', 'staging')).map(({id, unfinished}) => [id, unfinished])).toEqual([[pending, true], [kept[1], undefined], [kept[0], undefined]])

    const id = await writeSnapshot({...base, beforeState: new Map([['a', 3]]), replaces: pending})

    expect((await listSnapshots(rootDir, 'snippet', 'staging')).map((snapshot) => snapshot.id)).toEqual([id, kept[1]])
  })

  it('readSnapshot with no id reads the most recent snapshot', async () => {
    const empty = new Map()
    await writeSnapshot({afterState: empty, beforeState: new Map([['a', 1]]), environment: 'staging', resource: 'snippet', rootDir})
    await wait(2)
    const second = await writeSnapshot({afterState: empty, beforeState: new Map([['b', 2]]), environment: 'staging', resource: 'snippet', rootDir})

    const latest = await readSnapshot(rootDir, 'snippet', 'staging')
    expect(latest.id).toBe(second)
    expect(latest.beforeState).toEqual({b: 2})
  })

  it('lists snapshots newest first, scoped to one resource', async () => {
    const empty = new Map()
    const first = await writeSnapshot({afterState: empty, beforeState: empty, environment: 'staging', resource: 'snippet', rootDir})
    await wait(2)
    const second = await writeSnapshot({afterState: empty, beforeState: empty, environment: 'staging', resource: 'snippet', rootDir})
    await writeSnapshot({afterState: empty, beforeState: empty, environment: 'staging', resource: 'form', rootDir})

    const snippetSnapshots = await listSnapshots(rootDir, 'snippet', 'staging')

    expect(snippetSnapshots.map((s) => s.id)).toEqual([second, first])
  })

  it('lists an empty array when nothing has ever been snapshotted for a resource', async () => {
    expect(await listSnapshots(rootDir, 'snippet', 'staging')).toEqual([])
  })

  it('readSnapshot throws a clear error when there are no snapshots at all', async () => {
    await expect(readSnapshot(rootDir, 'snippet', 'staging')).rejects.toThrow(/No snapshots found for "snippet" on "staging"/u)
  })

  it('readSnapshot throws a clear error for an unknown id', async () => {
    await expect(readSnapshot(rootDir, 'snippet', 'staging', '123')).rejects.toThrow(/Snapshot "123" not found for "snippet" on "staging"/u)
  })

  it('prunes down to the retention limit, oldest first, on every write', async () => {
    const empty = new Map()
    const ids = await pMap([1, 2, 3, 4, 5], async () => {
      const id = await writeSnapshot({afterState: empty, beforeState: empty, environment: 'staging', resource: 'snippet', retain: 3, rootDir})
      await wait(2)
      return id
    }, {concurrency: 1})

    const remaining = await listSnapshots(rootDir, 'snippet', 'staging')

    expect(remaining.map((s) => s.id)).toEqual(ids.toReversed().slice(0, 3))
  })

  it('skips a corrupted snapshot file instead of failing the whole listing', async () => {
    const empty = new Map()
    const id = await writeSnapshot({afterState: empty, beforeState: empty, environment: 'staging', resource: 'snippet', rootDir})
    writeFileSync(join(rootDir, '.loopress', 'snapshots', 'snippet', 'staging', '999999999999.json'), '{ not valid json')

    const snapshots = await listSnapshots(rootDir, 'snippet', 'staging')

    expect(snapshots.map((s) => s.id)).toEqual([id])
  })

  it('scopes listing, reading, and pruning by environment: a staging snapshot never answers a production rollback', async () => {
    const empty = new Map()
    const stagingId = await writeSnapshot({
      afterState: empty,
      beforeState: new Map([['a', 'staging value']]),
      environment: 'staging',
      resource: 'snippet',
      rootDir,
    })
    await wait(2)
    const productionId = await writeSnapshot({
      afterState: empty,
      beforeState: new Map([['a', 'production value']]),
      environment: 'production',
      resource: 'snippet',
      rootDir,
    })

    expect((await listSnapshots(rootDir, 'snippet', 'staging')).map((s) => s.id)).toEqual([stagingId])
    expect((await listSnapshots(rootDir, 'snippet', 'production')).map((s) => s.id)).toEqual([productionId])

    // The most recent snapshot overall is production's, but a staging rollback must still
    // resolve to staging's own latest, never fall through to it.
    const latestForStaging = await readSnapshot(rootDir, 'snippet', 'staging')
    expect(latestForStaging.id).toBe(stagingId)
    expect(latestForStaging.beforeState).toEqual({a: 'staging value'})

    // An explicit --to id from another environment must not be readable through this one.
    await expect(readSnapshot(rootDir, 'snippet', 'staging', productionId)).rejects.toThrow(/not found/u)
  })

  it('prunes only the current environment, never another one sharing the same resource', async () => {
    const empty = new Map()
    await pMap([1, 2, 3], async () => {
      await writeSnapshot({afterState: empty, beforeState: empty, environment: 'staging', resource: 'snippet', retain: 1, rootDir})
      await wait(2)
    }, {concurrency: 1})

    await writeSnapshot({afterState: empty, beforeState: empty, environment: 'production', resource: 'snippet', retain: 1, rootDir})

    expect(await listSnapshots(rootDir, 'snippet', 'staging')).toHaveLength(1)
    expect(await listSnapshots(rootDir, 'snippet', 'production')).toHaveLength(1)
  })

  it('retries with the next millisecond instead of overwriting an existing snapshot file', async () => {
    const empty = new Map()
    const realNow = Date.now
    vi.spyOn(Date, 'now').mockReturnValue(realNow())
    try {
      const first = await writeSnapshot({afterState: empty, beforeState: new Map([['a', 'first']]), environment: 'staging', resource: 'snippet', rootDir})
      const second = await writeSnapshot({afterState: empty, beforeState: new Map([['a', 'second']]), environment: 'staging', resource: 'snippet', rootDir})

      expect(second).not.toBe(first)
      const firstSnapshot = await readSnapshot(rootDir, 'snippet', 'staging', first)
      expect(firstSnapshot.beforeState).toEqual({a: 'first'})
    } finally {
      vi.spyOn(Date, 'now').mockRestore()
    }
  })

  it('writes one sanitized directory per environment, the JSON pretty-printed with a final newline', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000, toFake: ['Date']})
    try {
      const id = await writeSnapshot({afterState: new Map(), beforeState: new Map([['a', 1]]), environment: 'staging.eu', payload: {x: 1}, resource: 'snippet', rootDir})
      expect(id).toBe('1700000000000')
      const raw = readFileSync(join(rootDir, '.loopress', 'snapshots', 'snippet', 'staging-eu', `${id}.json`), 'utf8')
      expect(raw).toBe(
        JSON.stringify({afterState: {}, beforeState: {a: 1}, createdAt: '2023-11-14T22:13:20.000Z', environment: 'staging.eu', payload: {x: 1}, resource: 'snippet'}, null, 2) + '\n',
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists only files named after a numeric id', async () => {
    const id = await writeSnapshot({afterState: new Map(), beforeState: new Map(), environment: 'staging', resource: 'snippet', rootDir})
    const dir = join(rootDir, '.loopress', 'snapshots', 'snippet', 'staging')
    const content = readFileSync(join(dir, `${id}.json`), 'utf8')
    for (const name of ['x1.json', '1.json.bak', '2.jsonx', 'notes.json']) writeFileSync(join(dir, name), content)

    expect((await listSnapshots(rootDir, 'snippet', 'staging')).map((summary) => summary.id)).toEqual([id])
  })

  it('throws a listing error that is not a missing directory', async () => {
    mkdirSync(join(rootDir, '.loopress', 'snapshots', 'snippet'), {recursive: true})
    writeFileSync(join(rootDir, '.loopress', 'snapshots', 'snippet', 'staging'), 'not a directory')

    await expect(listSnapshots(rootDir, 'snippet', 'staging')).rejects.toMatchObject({code: 'ENOTDIR'})
  })

  it('throws a read error that is not a missing file as it is', async () => {
    mkdirSync(join(rootDir, '.loopress', 'snapshots', 'snippet', 'staging', '5.json'), {recursive: true})

    await expect(readSnapshot(rootDir, 'snippet', 'staging', '5')).rejects.toMatchObject({code: 'EISDIR'})
  })
})

