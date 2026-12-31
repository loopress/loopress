import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {
  clearSiteSnapshots,
  listSnapshotsWithSite,
  readSnapshotWithSite,
  resetSiteSnapshotWarning,
  sendSiteSnapshot,
  type SiteContext,
} from '../../../src/adapters/state/site-snapshots.js'
import {writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'

// What got throws on a plain HTTP error: the status sits on the cause's response.
function httpError(statusCode: number, body: Record<string, unknown> = {}): Error {
  return new Error(`Request failed (${statusCode})`, {cause: {response: {body: JSON.stringify(body), statusCode}}})
}

function context(wp: Partial<Record<'delete' | 'get' | 'post', ReturnType<typeof vi.fn>>>) {
  const warn = vi.fn<(message: string) => void>()
  const ctx: SiteContext = {siteUrl: 'https://acme.com', warn(message) { warn(message) }, wp: wp as unknown as WpClient}
  return Object.assign(ctx, {warnings: warn})
}

const ROW = {after: {a: 2}, before: {a: 1}, createdAt: '2026-11-29T10:00:00Z', id: 7, payload: null, resource: 'option'}

describe('site-snapshots', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-site-snapshots-'))
    resetSiteSnapshotWarning()
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  it('sends the before and after states of a push', async () => {
    const post = vi.fn().mockResolvedValue({})
    await sendSiteSnapshot(context({post}), {afterState: new Map([['a', 2]]), beforeState: new Map([['a', 1]]), resource: 'option'})

    expect(post).toHaveBeenCalledWith('loopress/v1/snapshots', {after: {a: 2}, before: {a: 1}, resource: 'option'})
  })

  it('sends nothing for a push that changed nothing', async () => {
    const post = vi.fn()
    await sendSiteSnapshot(context({post}), {afterState: new Map([['a', 1]]), beforeState: new Map([['a', 1]]), resource: 'option'})

    expect(post).not.toHaveBeenCalled()
  })

  it('warns once, whatever the number of calls, against a plugin without the routes', async () => {
    const post = vi.fn().mockRejectedValue(httpError(404, {code: 'rest_no_route'}))
    const ctx = context({post})
    const snapshot = {afterState: new Map([['a', 2]]), beforeState: new Map([['a', 1]]), resource: 'option'}

    await sendSiteSnapshot(ctx, snapshot)
    await sendSiteSnapshot(ctx, snapshot)

    expect(ctx.warnings).toHaveBeenCalledTimes(1)
    expect(ctx.warnings).toHaveBeenCalledWith(expect.stringContaining('without site-side snapshots'))
  })

  it('says why the site does not give a snapshot back', async () => {
    const get = vi.fn().mockRejectedValue(httpError(403, {error: 'Only a super admin can read it'}))

    await expect(readSnapshotWithSite(context({get}), rootDir, 'theme-template', 'production', '7')).rejects.toThrow('Request failed (403)')
  })

  it('only warns when the site refuses the snapshot', async () => {
    const ctx = context({post: vi.fn().mockRejectedValue(httpError(413, {error: 'Snapshot too large'}))})

    await sendSiteSnapshot(ctx, {afterState: new Map([['a', 2]]), beforeState: new Map([['a', 1]]), resource: 'option'})

    expect(ctx.warnings).toHaveBeenCalledWith(expect.stringContaining('Could not store the rollback snapshot on https://acme.com'))
  })

  it('tells the site that a push left no snapshot when the upload fails', async () => {
    const post = vi.fn().mockRejectedValueOnce(httpError(413)).mockRejectedValueOnce(httpError(400))
    const ctx = context({post})

    await sendSiteSnapshot(ctx, {afterState: new Map([['a', 2]]), beforeState: new Map([['a', 1]]), resource: 'option'})

    expect(post).toHaveBeenLastCalledWith('loopress/v1/snapshots', {missing: true, resource: 'option'})
    expect(ctx.warnings).toHaveBeenCalledTimes(1)
  })

  it('reads the latest snapshot from the site when there is no local one', async () => {
    const get = vi.fn().mockImplementation(async (path: string) =>
      path.startsWith('loopress/v1/snapshots?') ? {snapshots: [{createdAt: ROW.createdAt, id: 7}]} : ROW,
    )

    const snapshot = await readSnapshotWithSite(context({get}), rootDir, 'option', 'production')

    expect(get).toHaveBeenCalledWith('loopress/v1/snapshots?resource=option', expect.anything())
    expect(snapshot).toMatchObject({afterState: {a: 2}, beforeState: {a: 1}, id: '7', resource: 'option'})
  })

  // PHP has one empty array, sent as `[]`: the state before a first push, or after the last removal.
  it.each([
    ['before a first push', {after: {a: 2}, before: []}, {afterState: {a: 2}, beforeState: {}}],
    ['after the last removal', {after: [], before: {a: 1}}, {afterState: {}, beforeState: {a: 1}}],
  ])('reads the empty state %s, sent as an array', async (_when, states, expected) => {
    const get = vi.fn().mockResolvedValue({...ROW, ...states})

    expect(await readSnapshotWithSite(context({get}), rootDir, 'option', 'production', '7')).toMatchObject(expected)
  })

  it('prefers the local snapshot and never asks the site', async () => {
    const get = vi.fn()
    const id = await writeSnapshot({afterState: new Map(), beforeState: new Map(), environment: 'production', resource: 'option', rootDir})

    const snapshot = await readSnapshotWithSite(context({get}), rootDir, 'option', 'production')

    expect(snapshot.id).toBe(id)
    expect(get).not.toHaveBeenCalled()
  })

  it('keeps the "no snapshots" error when the site has none either', async () => {
    const get = vi.fn().mockResolvedValue({snapshots: []})

    await expect(readSnapshotWithSite(context({get}), rootDir, 'option', 'production')).rejects.toThrow(/No snapshots found for "option"/u)
  })

  it('never restores a snapshot of another resource by id', async () => {
    const get = vi.fn().mockResolvedValue({...ROW, resource: 'snippet'})

    await expect(readSnapshotWithSite(context({get}), rootDir, 'option', 'production', '7')).rejects.toThrow(/not found/u)
  })

  it('lists the site copies when there is no local one, and nothing against an old plugin', async () => {
    const list = context({get: vi.fn().mockResolvedValue({snapshots: [{createdAt: ROW.createdAt, id: 7}]})})
    expect(await listSnapshotsWithSite(list, rootDir, 'option', 'production')).toEqual([
      {createdAt: ROW.createdAt, environment: 'https://acme.com', id: '7', resource: 'option'},
    ])

    const old = context({get: vi.fn().mockRejectedValue(httpError(404, {code: 'rest_no_route'}))})
    expect(await listSnapshotsWithSite(old, rootDir, 'option', 'production')).toEqual([])
  })

  it.each([
    ['set', {missingSince: '2026-12-31 10:00:00'}, true],
    ['null', {missingSince: null}, false],
    ['absent (older plugin)', {}, false],
  ])('when missingSince is %s', async (_, extra, missing) => {
    const get = vi.fn(async (path: string) => (path.endsWith('/7') ? ROW : {snapshots: [{createdAt: ROW.createdAt, id: 7}], ...extra}))
    const ctx = context({get})

    const latest = readSnapshotWithSite(ctx, rootDir, 'option', 'production', undefined, {ofLastPush: true})
    const outcome = await latest.then((snapshot) => snapshot.id).catch(String)
    expect(outcome).toContain(missing ? 'left no snapshot' : '7')
    // A snapshot picked by id is restored either way.
    await expect(readSnapshotWithSite(ctx, rootDir, 'option', 'production', '7', {ofLastPush: true})).resolves.toMatchObject({id: '7'})

    expect(await listSnapshotsWithSite(ctx, rootDir, 'option', 'production')).toHaveLength(1)
    expect(ctx.warnings).toHaveBeenCalledTimes(missing ? 1 : 0)
  })

  it('clears the site snapshots of one resource', async () => {
    const del = vi.fn().mockResolvedValue({deleted: 3})

    expect(await clearSiteSnapshots(context({delete: del}), 'option')).toBe(3)
    expect(del).toHaveBeenCalledWith('loopress/v1/snapshots?resource=option')
  })

  it('sends the payload of a push, even one whose states did not change', async () => {
    const post = vi.fn().mockResolvedValue({})
    await sendSiteSnapshot(context({post}), {afterState: new Map([['a', 1]]), beforeState: new Map([['a', 1]]), payload: {css: 'x'}, resource: 'theme-template'})

    expect(post.mock.calls).toEqual([['loopress/v1/snapshots', {after: {a: 1}, before: {a: 1}, payload: {css: 'x'}, resource: 'theme-template'}]])
  })

  it('reads the site copies with a short timeout, the payload only when there is one', async () => {
    const withPayload = {...ROW, id: 8, payload: {css: 'x'}}
    const get = vi.fn().mockImplementation(async (path: string) => {
      if (path.startsWith('loopress/v1/snapshots?')) return {snapshots: [{createdAt: ROW.createdAt, id: 7}]}
      return path.endsWith('/8') ? withPayload : ROW
    })
    const ctx = context({get})

    expect(await readSnapshotWithSite(ctx, rootDir, 'option', 'production')).toStrictEqual({
      afterState: {a: 2},
      beforeState: {a: 1},
      createdAt: ROW.createdAt,
      environment: 'https://acme.com',
      id: '7',
      resource: 'option',
    })
    expect((await readSnapshotWithSite(ctx, rootDir, 'option', 'production', '8')).payload).toEqual({css: 'x'})
    expect(get.mock.calls).toEqual([
      ['loopress/v1/snapshots?resource=option', {timeoutMs: 10_000}],
      ['loopress/v1/snapshots/7', {timeoutMs: 10_000}],
      ['loopress/v1/snapshots/8', {timeoutMs: 10_000}],
    ])
  })

  it('reads no site copy when the site lists none', async () => {
    const get = vi.fn().mockImplementation(async (path: string) => (path.startsWith('loopress/v1/snapshots?') ? {snapshots: []} : ROW))

    await expect(readSnapshotWithSite(context({get}), rootDir, 'option', 'production')).rejects.toThrow('No snapshots found for "option" on "production".')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('warns about an old plugin when listing or reading a site copy, and keeps the local error', async () => {
    const listing = context({get: vi.fn().mockRejectedValue(httpError(404, {code: 'rest_no_route'}))})
    await expect(readSnapshotWithSite(listing, rootDir, 'option', 'production')).rejects.toThrow('No snapshots found')
    expect(listing.warnings).toHaveBeenCalledTimes(1)

    resetSiteSnapshotWarning()
    const reading = context({get: vi.fn().mockRejectedValue(httpError(404, {code: 'rest_no_route'}))})
    await expect(readSnapshotWithSite(reading, rootDir, 'option', 'production', '9')).rejects.toThrow('Snapshot "9" not found')
    expect(reading.warnings).toHaveBeenCalledTimes(1)

    resetSiteSnapshotWarning()
    const listFailing = context({get: vi.fn().mockRejectedValue(httpError(500))})
    await expect(readSnapshotWithSite(listFailing, rootDir, 'option', 'production')).rejects.toThrow('No snapshots found')
    expect(listFailing.warnings).not.toHaveBeenCalled()

    resetSiteSnapshotWarning()
    const failing = context({get: vi.fn().mockRejectedValue(httpError(500))})
    await expect(readSnapshotWithSite(failing, rootDir, 'option', 'production', '9')).rejects.toThrow('Snapshot "9" not found')
    expect(failing.warnings).not.toHaveBeenCalled()
  })
})

