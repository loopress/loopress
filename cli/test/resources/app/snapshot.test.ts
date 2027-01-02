import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {
  APP_RESOURCE,
  APP_SNAPSHOT_MAX_BYTES,
  appProvider,
  appSnapshotPayload,
  appsState,
  createdApps,
  megabytes,
  removedAppPayload,
  replacedBundle,
  restoreApps,
} from '../../../src/resources/app/snapshot.js'
import {notFoundError} from '../../helpers/http-error.js'
import {sha256} from '../../helpers/sha256.js'

const b64 = (text: string) => Buffer.from(text).toString('base64')

describe('app snapshot helpers', () => {
  it('formats megabytes with one decimal', () => {
    expect(megabytes(1024 * 1024)).toBe('1.0 MB')
    expect(megabytes(25 * 1024 * 1024)).toBe('25.0 MB')
    expect(megabytes(1.5 * 1024 * 1024)).toBe('1.5 MB')
    expect(APP_RESOURCE).toBe('app')
    expect(APP_SNAPSHOT_MAX_BYTES).toBe(26_214_400)
  })

  it('reads the apps created by a push, nothing otherwise', () => {
    expect(createdApps({payload: {bundles: {}, created: ['a', 'b']}} as never)).toEqual(['a', 'b'])
    expect(createdApps({payload: {bundles: {}}} as never)).toEqual([])
    expect(createdApps({payload: 'x'} as never)).toEqual([])
    expect(createdApps({} as never)).toEqual([])
  })

  it('describes the provider and reads the local apps from their committed dist/', async () => {
    expect(appProvider).toMatchObject({dirKind: 'app', resource: 'app', title: 'Apps'})
    const root = mkdtempSync(join(tmpdir(), 'lps-app-local-'))
    try {
      mkdirSync(join(root, 'built', 'dist'), {recursive: true})
      writeFileSync(join(root, 'built', 'loopress.app.json'), '{}')
      writeFileSync(join(root, 'built', 'dist', 'index.html'), '<script type="module" src="app.js"></script>')
      writeFileSync(join(root, 'built', 'dist', 'app.js'), 'x')
      mkdirSync(join(root, 'unbuilt'))
      writeFileSync(join(root, 'unbuilt', 'loopress.app.json'), '{}')
      mkdirSync(join(root, 'not-an-app'))
      const warnings: string[] = []
      const state = await appProvider.local(root, (message) => {
        warnings.push(message)
      })
      expect(state.size).toBe(1)
      expect(state.has('built')).toBe(true)
      expect(state.get('built')).toMatchObject({mountSelector: '#loopress-app-built', routing: 'hash'})
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('unbuilt: No files in')
      expect((await appProvider.local(join(root, 'missing'), () => {})).size).toBe(0)
    } finally {
      rmSync(root, {force: true, recursive: true})
    }
  })
})

describe('local apps', () => {
  it('leaves out, with a warning, an app two folders declare', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lps-app-local-'))
    try {
      for (const [folder, config] of [['folder', '{"name": "search"}'], ['search', '{}'], ['other', '{"name": "portal"}'], ['broken', '{']] as const) {
        mkdirSync(join(root, folder, 'dist'), {recursive: true})
        writeFileSync(join(root, folder, 'loopress.app.json'), config)
        writeFileSync(join(root, folder, 'dist', 'index.html'), '<script type="module" src="app.js"></script>')
        writeFileSync(join(root, folder, 'dist', 'app.js'), folder)
      }

      const warnings: string[] = []
      const state = await appProvider.local(root, (message) => {
        warnings.push(message)
      })

      expect(state.keys().toArray()).toEqual(['portal'])
      expect(warnings).toEqual([
        expect.stringContaining('Several app folders declare the same name: "search" (folder, search).'),
        expect.stringContaining('is not valid JSON'),
      ])
    } finally {
      rmSync(root, {force: true, recursive: true})
    }
  })
})

describe('appsState', () => {
  it('keys each committed app by name with its manifest, defaults filled in', async () => {
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/apps') return [{committed: true, name: 'full'}, {committed: true, name: 'bare'}, {committed: false, name: 'draft'}, {committed: true, name: 'gone'}]
      if (path === 'loopress/v1/apps/full/manifest') {
        return {buildId: 'b1', crossOrigin: 'anonymous', entry: {scripts: ['a.js'], styles: ['a.css']}, files: [{path: 'a.js', sha256: 'x', size: 1}], mountSelector: '#app', name: 'full', routing: 'history'}
      }

      if (path === 'loopress/v1/apps/bare/manifest') return {}
      throw notFoundError()
    })
    const names = new Set<string>()
    const state = await appsState({get} as never, names)
    expect([...names]).toEqual(['full', 'bare', 'draft', 'gone'])
    expect(state.keys().toArray()).toEqual(['full', 'bare'])
    expect(state.get('full')).toEqual({
      buildId: 'b1',
      crossOrigin: 'anonymous',
      entry: {scripts: ['a.js'], styles: ['a.css']},
      files: [{path: 'a.js', sha256: 'x', size: 1}],
      mountSelector: '#app',
      routing: 'history',
    })
    expect(state.get('bare')).toEqual({buildId: null, crossOrigin: null, entry: {scripts: [], styles: []}, files: [], mountSelector: null, routing: 'hash'})
  })

  it('marks an app whose files are not those of its committed build for a diff, only the ones it has a bundle of for a rollback', async () => {
    const site = (intact?: boolean) => ({
      get: vi.fn(async (path: string) => (path === 'loopress/v1/apps' ? [{committed: true, name: 'a'}] : {buildId: 'b1', intact})),
    }) as unknown as WpClient
    const read = async (intact?: boolean, ids?: string[], payload?: Record<string, unknown>) => (await appProvider.remote(site(intact), () => {}, '', ids, payload)).get('a')
    const bundle = {buildId: 'b1', files: {}}

    expect(await read(false)).toMatchObject({buildId: 'b1', intact: false})
    expect(await read(true)).not.toHaveProperty('intact')
    // A plugin too old to check its files.
    expect(await read()).not.toHaveProperty('intact')
    expect(await read(false, ['a'])).not.toHaveProperty('intact')
    expect(await read(false, ['a'], {bundles: {a: {after: bundle}}})).toMatchObject({intact: false})
  })

  it('rethrows a manifest error that is not a 404', async () => {
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/apps') return [{committed: true, name: 'a'}]
      throw new Error('boom')
    })
    await expect(appsState({get} as never)).rejects.toThrow('boom')
  })
})

describe('appSnapshotPayload', () => {
  const bundle = (buildId: string, files: Record<string, string>) => ({buildId, files})

  it('keeps each pushed bundle with the one it replaced', () => {
    const result = appSnapshotPayload({
      created: ['new'],
      missing: {x: 'why'},
      pushed: {a: {after: bundle('2', {'f.js': 'abcd'})}, new: {after: bundle('1', {'g.js': 'ef'})}},
      replaced: {a: bundle('1', {'f.js': 'xy'})},
    })
    expect(result).toEqual({
      bytes: 8,
      overCap: false,
      payload: {
        bundles: {a: {after: bundle('2', {'f.js': 'abcd'}), before: bundle('1', {'f.js': 'xy'})}, new: {after: bundle('1', {'g.js': 'ef'})}},
        created: ['new'],
        missing: {x: 'why'},
      },
    })
  })

  it('keeps no bundle above the cap, and says why for every pushed app', () => {
    const big = 'x'.repeat(APP_SNAPSHOT_MAX_BYTES + 1)
    const result = appSnapshotPayload({created: ['c'], missing: {old: 'r'}, pushed: {a: {after: bundle('2', {'f.js': big})}}, replaced: {}})
    expect(result.overCap).toBe(true)
    expect(result.bytes).toBe(APP_SNAPSHOT_MAX_BYTES + 1)
    expect(result.payload.bundles).toEqual({})
    expect(result.payload.created).toEqual(['c'])
    expect(result.payload.missing).toEqual({
      a: 'the bundles of that push took 25.0 MB, above the 25.0 MB a snapshot keeps',
      old: 'r',
    })
    const exact = appSnapshotPayload({created: [], missing: {}, pushed: {a: {after: bundle('2', {'f.js': 'x'.repeat(APP_SNAPSHOT_MAX_BYTES)})}}, replaced: {}})
    expect(exact.overCap).toBe(false)
  })

  it('does not read a replaced bundle off the prototype', () => {
    const result = appSnapshotPayload({created: [], missing: {}, pushed: {constructor: {after: bundle('1', {})}}, replaced: {}})
    expect(result.payload.bundles.constructor).toEqual({after: bundle('1', {})})
  })
})

describe('removedAppPayload', () => {
  const manifest = (files: Array<{path: string; sha256: string}>) => ({buildId: 'b1', files})

  it('keeps the committed build as the bundle a rollback uploads', async () => {
    const get = vi.fn(async (path: string) => ({content: b64(path.includes('a.js') ? 'AAA' : 'BBB')}))
    const result = await removedAppPayload({get} as never, 'shop', manifest([{path: 'a.js', sha256: sha256('AAA')}, {path: 's p.css', sha256: sha256('BBB')}]))
    expect(get).toHaveBeenCalledWith('loopress/v1/apps/shop/asset?path=a.js')
    expect(get).toHaveBeenCalledWith('loopress/v1/apps/shop/asset?path=s%20p.css')
    expect(result).toEqual({
      overCap: undefined,
      payload: {bundles: {shop: {after: {buildId: '', files: {}}, before: {buildId: 'b1', files: {'a.js': b64('AAA'), 's p.css': b64('BBB')}}}}},
    })
  })

  it('keeps nothing for an app with no committed build', async () => {
    expect(await removedAppPayload({get: vi.fn()} as never, 'shop', {})).toEqual({overCap: undefined, payload: {bundles: {}}})
    expect(await removedAppPayload({get: vi.fn()} as never, 'shop', null)).toEqual({overCap: undefined, payload: {bundles: {}}})
  })

  it('says why when a file does not match its hash, or the site cannot give it back', async () => {
    const wrong = await removedAppPayload({get: vi.fn().mockResolvedValue({content: b64('other')})} as never, 'shop', manifest([{path: 'a.js', sha256: sha256('AAA')}]))
    const reason = 'the site could not give its files back: a.js on the site does not match the build it has committed'
    expect(wrong).toEqual({overCap: reason, payload: {bundles: {}, missing: {shop: reason}}})
    const down = await removedAppPayload({get: vi.fn().mockRejectedValue(new Error('offline'))} as never, 'shop', manifest([{path: 'a.js', sha256: 'x'}]))
    expect(down.overCap).toBe('the site could not give its files back: offline')
    const odd = await removedAppPayload({get: vi.fn().mockRejectedValue('text')} as never, 'shop', manifest([{path: 'a.js', sha256: 'x'}]))
    expect(odd.overCap).toBe('the site could not give its files back: text')
  })

  it('stops reading above the cap', async () => {
    const content = 'x'.repeat(APP_SNAPSHOT_MAX_BYTES + 1)
    const result = await removedAppPayload({get: vi.fn().mockResolvedValue({content})} as never, 'shop', manifest([{path: 'a.js', sha256: sha256(content)}]))
    expect(result.overCap).toBeDefined()
    expect(result.payload.missing?.shop).toBeDefined()
  })
})

describe('replacedBundle', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-app-'))
    mkdirSync(join(dir, 'dist'))
    writeFileSync(join(dir, 'dist', 'same.js'), 'SAME')
  })
  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const after: Parameters<typeof replacedBundle>[0]['after'] = {
    buildId: 'new',
    entry: {scripts: [], styles: []},
    files: [{path: 'same.js', sha256: sha256('SAME'), size: 4}],
    mountSelector: '#app',
    name: 'shop',
    routing: 'hash',
  }
  const options = (before: unknown, wp: unknown) => ({after, before, distDir: join(dir, 'dist'), environment: 'staging', rootDir: dir, wp: wp as never})

  it('replaces nothing for a new app or the same build', async () => {
    expect(await replacedBundle(options(undefined, {}))).toBeUndefined()
    expect(await replacedBundle(options({}, {}))).toBeUndefined()
    expect(await replacedBundle(options({buildId: 'new'}, {}))).toBeUndefined()
  })

  it('takes unchanged files from dist and the others from the site, checking their hash', async () => {
    const get = vi.fn().mockResolvedValue({content: b64('OLD')})
    const before = {buildId: 'old', files: [{path: 'same.js', sha256: sha256('SAME')}, {path: 'old one.js', sha256: sha256('OLD')}]}
    expect(await replacedBundle(options(before, {get}))).toEqual({buildId: 'old', files: {'old one.js': b64('OLD'), 'same.js': b64('SAME')}})
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('loopress/v1/apps/shop/asset?path=old%20one.js')
    const tampered = options({buildId: 'old', files: [{path: 'x.js', sha256: sha256('NOPE')}]}, {get})
    await expect(replacedBundle(tampered)).rejects.toThrow(
      'x.js on the site does not match the build it has committed',
    )
  })
})

describe('replacedBundle from a kept snapshot', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-app-kept-'))
  })
  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const after = {buildId: 'new', entry: {scripts: [], styles: []}, files: [], mountSelector: '#app', name: 'shop', routing: 'hash' as const}
  const keep = async (payload?: Record<string, unknown>, environment = 'staging') => {
    await writeSnapshot({afterState: new Map(), beforeState: new Map(), environment, ...(payload && {payload}), resource: APP_RESOURCE, rootDir: dir})
    await new Promise((resolve) => {
      setTimeout(resolve, 2)
    })
  }

  const replaced = async (buildId: string) => {
    const get = vi.fn()
    const bundle = await replacedBundle({after, before: {buildId, files: [{path: 'a.js', sha256: 'x'}]}, distDir: dir, environment: 'staging', rootDir: dir, wp: {get} as unknown as WpClient})
    return {bundle, get}
  }

  it('takes the bundle a push sent, or the one it replaced, newest snapshot first, without asking the site', async () => {
    await keep({bundles: {shop: {after: {buildId: 'old', files: {'a.js': 'OLDEST'}}}}})
    await keep({bundles: {shop: {after: {buildId: 'mid', files: {'a.js': 'MID'}}, before: {buildId: 'old', files: {'a.js': 'OLD'}}}}})
    await keep({bundles: {other: {after: {buildId: 'old', files: {'a.js': 'OTHER'}}}}})
    await keep()
    await keep({bundles: 'broken'})
    await keep({bundles: {shop: {after: {buildId: 'old', files: {'a.js': 'PRODUCTION'}}}}}, 'production')

    expect(await replaced('old')).toEqual({bundle: {buildId: 'old', files: {'a.js': 'OLD'}}, get: expect.anything()})
    const mid = await replaced('mid')
    expect(mid.bundle).toEqual({buildId: 'mid', files: {'a.js': 'MID'}})
    expect(mid.get).not.toHaveBeenCalled()
  })

  it('asks the site when no kept bundle has that build', async () => {
    await keep({bundles: {shop: {after: {buildId: 'mid', files: {'a.js': 'MID'}}}}})
    const get = vi.fn().mockResolvedValue({content: b64('OLD')})
    const before = {buildId: 'old', files: [{path: 'a.js', sha256: sha256('OLD')}]}
    expect(await replacedBundle({after, before, distDir: dir, environment: 'staging', rootDir: dir, wp: {get} as unknown as WpClient})).toEqual({buildId: 'old', files: {'a.js': b64('OLD')}})
    expect(get).toHaveBeenCalledTimes(1)
  })
})

describe('app snapshot inputs', () => {
  it('never asks the site for the manifest of an app that was not committed', async () => {
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/apps') return [{committed: false, name: 'draft'}]
      throw new Error(`unexpected ${path}`)
    })
    expect((await appsState({get} as never)).size).toBe(0)
  })

  it('keeps an app build with no file list as an empty bundle, asking the site for nothing', async () => {
    const get = vi.fn()
    expect(await removedAppPayload({get} as never, 'shop', {buildId: 'b1'})).toEqual({
      overCap: undefined,
      payload: {bundles: {shop: {after: {buildId: '', files: {}}, before: {buildId: 'b1', files: {}}}}},
    })
    expect(get).not.toHaveBeenCalled()
  })

  it('replaces nothing when the site build id is not a string', async () => {
    const after = {buildId: 'new', entry: {scripts: [], styles: []}, files: [], mountSelector: '#app', name: 'shop', routing: 'hash' as const}
    expect(await replacedBundle({after, before: {buildId: 5, files: []}, distDir: tmpdir(), environment: 'staging', rootDir: tmpdir(), wp: {} as unknown as WpClient})).toBeUndefined()
  })
})

describe('removedAppPayload at the cap', () => {
  const half = 'A'.repeat(APP_SNAPSHOT_MAX_BYTES / 2)
  const hash = (content: string) => createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex')
  const wpServing = (contents: Record<string, string>) => ({get: vi.fn(async (path: string) => ({content: contents[decodeURIComponent(path.split('path=', 2)[1] ?? '')]}))})

  it('keeps a build of exactly the cap', async () => {
    const result = await removedAppPayload(wpServing({'a.js': half, 'b.js': half}) as never, 'shop', {buildId: 'b1', files: [{path: 'a.js', sha256: hash(half)}, {path: 'b.js', sha256: hash(half)}]})
    expect(result.overCap).toBeUndefined()
    expect(Object.keys(result.payload.bundles.shop?.before?.files ?? {})).toEqual(['a.js', 'b.js'])
  })

  it('counts every file toward the cap and keeps nothing above it', async () => {
    const more = `${half}AAAA`
    const result = await removedAppPayload(wpServing({'a.js': more, 'b.js': half}) as never, 'shop', {buildId: 'b1', files: [{path: 'a.js', sha256: hash(more)}, {path: 'b.js', sha256: hash(half)}]})
    const reason = 'its build took more than 25.0 MB, above what a snapshot keeps'
    expect(result).toEqual({overCap: reason, payload: {bundles: {}, missing: {shop: reason}}})
  })

  it('says why, as the whole payload, when the site cannot give a file back', async () => {
    const result = await removedAppPayload({get: vi.fn().mockRejectedValue(new Error('gone'))} as never, 'shop', {buildId: 'b1', files: [{path: 'a.js', sha256: 'x'}]})
    const reason = 'the site could not give its files back: gone'
    expect(result).toEqual({overCap: reason, payload: {bundles: {}, missing: {shop: reason}}})
  })
})

describe('restoreApps', () => {
  const manifest = {buildId: 'b1', crossOrigin: 'anonymous', files: [{path: 'a.js', sha256: 's'}], routing: 'hash'}
  const bundle = {buildId: 'b1', files: {'a.js': b64('AAA')}}
  const run = async (snapshot: unknown, ids: string[], remove: string[] | undefined, wp: Record<string, unknown>) => {
    const log = vi.fn<(message: string) => void>()
    await restoreApps({ids, log, remove, snapshot, wp} as never)
    return log
  }

  it('uploads each file, commits the earlier manifest and removes the apps the push created', async () => {
    const wp = {delete: vi.fn(), post: vi.fn(), put: vi.fn()}
    const log = await run({beforeState: {shop: manifest}, payload: {bundles: {shop: {after: {buildId: 'b2', files: {}}, before: bundle}}}}, ['shop'], ['fresh'], wp)
    expect(wp.put).toHaveBeenCalledWith('loopress/v1/apps/shop/assets', {content: b64('AAA'), encoding: 'base64', path: 'a.js'})
    expect(wp.post).toHaveBeenCalledWith('loopress/v1/apps/shop/commit', {buildId: 'b1', crossOrigin: 'anonymous', files: manifest.files, name: 'shop', routing: 'hash'})
    expect(wp.delete).toHaveBeenCalledWith('loopress/v1/apps/fresh')
    expect(log.mock.calls.map(([line]) => line)).toEqual(['shop: uploaded 1 file, committed build b1', 'fresh: removed, that push created it'])
  })

  it('commits no crossOrigin that is not a string', async () => {
    const wp = {delete: vi.fn(), post: vi.fn(), put: vi.fn()}
    await run({beforeState: {shop: {...manifest, crossOrigin: null}}, payload: {bundles: {shop: {after: bundle}}}}, ['shop'], undefined, wp)
    expect(wp.post.mock.calls[0]?.[1]).not.toHaveProperty('crossOrigin')
  })

  it('refuses a snapshot with no payload, and removes nothing it was not asked to', async () => {
    const wp = {delete: vi.fn(), post: vi.fn(), put: vi.fn()}
    await expect(run({beforeState: {a: manifest}}, ['a'], undefined, wp)).rejects.toThrow('for a (the snapshot has no copy of it). Nothing was changed')
    await run({beforeState: {}, payload: {bundles: {}}}, [], undefined, wp)
    expect(wp.delete).not.toHaveBeenCalled()
    expect(wp.put).not.toHaveBeenCalled()
  })

  it('refuses, changing nothing, when a build has no copy', async () => {
    const wp = {delete: vi.fn(), post: vi.fn(), put: vi.fn()}
    const message = (list: string) => `No copy of the build the site had before that push for ${list}. Nothing was changed: check out that build in Git and run \`lps app push\` instead.`
    await expect(run({beforeState: {a: manifest, b: manifest, c: manifest, d: 'x'}, payload: {bundles: {b: {after: {buildId: 'other', files: {}}}, c: {after: {buildId: 'b1', files: {}}}}, missing: {d: 'too big'}}}, ['a', 'b', 'c', 'd'], ['x'], wp)).rejects.toThrow(
      message('a (the snapshot has no copy of it), b (the snapshot has no copy of it), c (the snapshot has no copy of a.js), d (too big)'),
    )
    expect(wp.put).not.toHaveBeenCalled()
    expect(wp.delete).not.toHaveBeenCalled()
  })
})
