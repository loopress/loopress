import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it, vi} from 'vitest'

import {type Snapshot} from '../../../src/adapters/state/snapshot-store.js'
import {type ResourceState} from '../../../src/core/diff-state.js'
import {type RollbackRestore} from '../../../src/core/rollback-command.js'
import {
  composerDowngrades,
  composerProvider,
  lockedVersions,
  packageDowngrades,
  pluginLockProvider,
  pluginLockState,
  restoreComposer,
  restoreIntent,
  restorePlugins,
  restoreThemes,
  themeLockProvider,
  themeLockState,
} from '../../../src/resources/dependencies/lockfile.js'

const lock = (packages: Array<{name: string; version: string}>, dev: Array<{name: string; version: string}> = []) =>
  JSON.stringify({packages, 'packages-dev': dev})

const nativePlugin = (slug: string, version: string, status = 'active') => ({
  name: slug,
  plugin: `${slug}/${slug}.php`,
  plugin_uri: '',
  status,
  version,
})
const nativeTheme = (slug: string, version: string, status = 'inactive') => ({status, stylesheet: slug, version})

function fakeWp(routes: Record<string, unknown>) {
  const get = vi.fn(async (path: string) => {
    const value = routes[path]
    if (value instanceof Error) throw value
    if (typeof value === 'function') return (value as () => unknown)()
    return value
  })
  return {get, post: vi.fn().mockResolvedValue({output: ''}), put: vi.fn().mockResolvedValue({})}
}

const withResponse = (statusCode: number, body: unknown) => new Error('boom', {cause: {response: {body: JSON.stringify(body), statusCode}}})

describe('lockedVersions', () => {
  it('reads packages and packages-dev, filtered and stripped by prefix', () => {
    const raw = lock([{name: 'wpackagist-plugin/a', version: '1.0.0'}, {name: 'x/y', version: '2'}], [{name: 'wpackagist-plugin/b', version: '3'}])
    expect([...lockedVersions(raw, 'wpackagist-plugin/')]).toEqual([['a', '1.0.0'], ['b', '3']])
    expect([...lockedVersions(raw)]).toEqual([['wpackagist-plugin/a', '1.0.0'], ['x/y', '2'], ['wpackagist-plugin/b', '3']])
  })

  it('tolerates anything that is not a lock', () => {
    for (const value of [undefined, null, 4, '', 'nope', '[]', '"x"', '{"packages":"x"}', '{"packages":[1,{"name":1,"version":"1"},{"name":"a"}]}']) {
      expect(lockedVersions(value).size).toBe(0)
    }
  })
})

describe('lock states', () => {
  it('plugins: installed version, lock version and active flag, one entry per slug', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/lock': {composerLock: lock([{name: 'wpackagist-plugin/a', version: '1.0.0'}])},
      'wp/v2/plugins': [nativePlugin('a', '1.1.0'), nativePlugin('b', '2.0.0', 'inactive'), nativePlugin('a', '0.9', 'inactive')],
    })
    const state = await pluginLockState(wp as never)
    expect([...state]).toEqual([
      ['a', {active: true, locked: '1.0.0', version: '1.1.0'}],
      ['b', {active: false, version: '2.0.0'}],
    ])
  })

  it('themes: no lock on the site means no locked version', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/lock': new Error('nf', {cause: {response: {statusCode: 404}}}),
      'wp/v2/themes': [nativeTheme('t', '1.2.3', 'active')],
    })
    expect([...(await themeLockState(wp as never))]).toEqual([['t', {version: '1.2.3'}]])
  })

  it('themes: locked versions come from the theme prefix', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/lock': {composerLock: lock([{name: 'wpackagist-theme/t', version: '1.0.0'}, {name: 'wpackagist-plugin/t', version: '9'}])},
      'wp/v2/themes': [nativeTheme('t', '1.2.3')],
    })
    expect([...(await themeLockState(wp as never))]).toEqual([['t', {locked: '1.0.0', version: '1.2.3'}]])
  })

  it('rethrows a lock error that is not a 404', async () => {
    const wp = fakeWp({'loopress/v1/composer/lock': withResponse(500, {}), 'wp/v2/themes': []})
    await expect(themeLockState(wp as never)).rejects.toThrow('boom')
  })
})

describe('providers', () => {
  it('describe themselves and only read the site', async () => {
    expect(pluginLockProvider).toMatchObject({dirKind: 'option', resource: 'plugin', title: 'Plugins'})
    expect(themeLockProvider).toMatchObject({dirKind: 'theme-style', resource: 'theme-version', title: 'Theme versions'})
    expect(composerProvider).toMatchObject({dirKind: 'option', resource: 'composer', title: 'Composer dependencies'})
    await expect(pluginLockProvider.local('', () => {})).rejects.toThrow('Plugins are only compared on the site.')
    await expect(themeLockProvider.local('', () => {})).rejects.toThrow('Theme versions are only compared on the site.')
  })

  it('composer: reads the project files, as the site holds them when they only differ in form', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lps-composer-plan-'))
    try {
      await writeFile(join(root, 'composer.json'), '{"require": {"a/b": "^1.0"}}')
      const files = await composerProvider.local(root, () => {})
      expect(files.keys().toArray()).toEqual(['composer.json'])
      const site = '{\n    "require": {\n        "a/b": "^1.0"\n    }\n}'
      expect(composerProvider.matchSite?.(files, new Map([['composer.json', site]])).get('composer.json')).toBe(site)
      expect(composerProvider.matchSite?.(files, new Map([['composer.json', '{"require": {}}']])).get('composer.json')).toBe(files.get('composer.json'))
    } finally {
      await rm(root, {force: true, recursive: true})
    }
  })

  it('remote delegates to the lock readers', async () => {
    const wp = fakeWp({'loopress/v1/composer/lock': {composerLock: lock([])}, 'wp/v2/plugins': [nativePlugin('a', '1')], 'wp/v2/themes': [nativeTheme('t', '1')]})
    expect([...(await pluginLockProvider.remote(wp as never, () => {}, ''))].map(([slug]) => slug)).toEqual(['a'])
    expect([...(await themeLockProvider.remote(wp as never, () => {}, ''))].map(([slug]) => slug)).toEqual(['t'])
  })
})

describe('restoreIntent', () => {
  it('keeps locked packages, and takes over an unlocked one the site now manages', () => {
    const current: ResourceState = new Map([
      ['managed-now', {locked: '5', version: '5'}],
      ['plain', {version: '1'}],
    ])
    const before = {
      a: {locked: '1.0.0', version: '1.0.1'},
      'managed-now': {version: '4.0.0'},
      plain: {version: '1.0.0'},
      junk: 'x',
      noversion: {locked: '1'},
    }
    expect(restoreIntent(before, current)).toEqual({a: '1.0.0', 'managed-now': '4.0.0'})
  })
})

describe('downgrades', () => {
  const snapshot = snapshotOf

  it('lists each package going to an older version, installed first then locked, no duplicates', () => {
    const current: ResourceState = new Map([
      ['a', {locked: '2.0.0', version: '3.0.0'}],
      ['b', {locked: '2.0.0', version: '2.0.0'}],
      ['c', {locked: '1.0.0', version: '1.0.0'}],
    ])
    const before = {a: {locked: '1.0.0', version: '1.0.0'}, b: {locked: '1.5.0', version: '1.5.0'}, c: {locked: '2.0.0', version: '2.0.0'}}
    expect(packageDowngrades({current, snapshot: snapshot(before)})).toEqual(['a 3.0.0 to 1.0.0', 'b 2.0.0 to 1.5.0', 'a 2.0.0 to 1.0.0'])
  })

  it('composer compares the two lock files', () => {
    const current: ResourceState = new Map([['composer.lock', lock([{name: 'a', version: '2.0.0'}, {name: 'b', version: '1.0.0'}])]])
    const before = {'composer.lock': lock([{name: 'a', version: '1.0.0'}, {name: 'b', version: '2.0.0'}])}
    expect(composerDowngrades({current, snapshot: snapshot(before)})).toEqual(['a 2.0.0 to 1.0.0'])
  })
})

function snapshotOf(beforeState: Record<string, unknown>): Snapshot {
  return {afterState: {}, beforeState, createdAt: '2026-01-01T00:00:00.000Z', environment: 'staging', resource: 'plugin'}
}

function context(wp: ReturnType<typeof fakeWp>, current: ResourceState, beforeState: Record<string, unknown>, force = false) {
  const log = vi.fn<(message: string) => void>()
  const warn = vi.fn<(message: string) => void>()
  const restore: Parameters<RollbackRestore>[0] = {current, environment: {}, force, ids: [], log, snapshot: snapshotOf(beforeState), warn, wp: wp as never}
  return {...restore, log, warn}
}

// Runs one restore, for the call to stay a single level inside expect().
async function restoring(restore: RollbackRestore, ...args: Parameters<typeof context>): Promise<void> {
  await restore(context(...args))
}

describe('restoreThemes', () => {
  const lockedTheme: ResourceState = new Map([['t', {locked: '1.0.0', version: '1.0.0'}]])

  it('refuses to uninstall the active theme', async () => {
    const wp = fakeWp({'wp/v2/themes': [nativeTheme('t', '1.0.0', 'active')]})
    await expect(restoring(restoreThemes, wp, lockedTheme, {})).rejects.toThrow(
      'Refusing to uninstall "t": it is the site\'s active theme. Switch the site to another theme, then roll back again.',
    )
  })

  it('refuses to take over the active theme', async () => {
    const wp = fakeWp({'wp/v2/themes': [nativeTheme('o', '1.0.0', 'active')]})
    await expect(restoring(restoreThemes, wp, new Map([['o', {version: '1.0.0'}]]), {o: {locked: '1.0.0', version: '1.0.0'}})).rejects.toThrow(
      'Refusing to take over "o": it is the site\'s active theme, installed outside Loopress. Switch the site to another theme, then roll back again.',
    )
  })

  it('syncs the themes section, logs the output and warns about themes it could not put back', async () => {
    const wp = fakeWp({'wp/v2/themes': [nativeTheme('t', '2.0.0')]})
    wp.post.mockResolvedValue({output: ' composer said hi \n'})
    const ctx = context(wp, new Map([['t', {locked: '2.0.0', version: '2.0.0'}]]), {gone: {version: '1'}, t: {locked: '1.0.0', version: '1.0.0'}}, true)
    await restoreThemes(ctx)
    expect(wp.post).toHaveBeenCalledWith('loopress/v1/composer/sync', {force: true, intent: {themes: {t: '1.0.0'}}, lock: null}, {timeoutMs: 600_000})
    expect(ctx.log).toHaveBeenCalledWith('Running Composer on the server, this can take a few minutes...')
    expect(ctx.log).toHaveBeenCalledWith('composer said hi')
    expect(ctx.warn).toHaveBeenCalledWith('Installed outside Loopress, could not be put back: gone. Reinstall them by hand.')
  })

  it('does not run Composer when nothing differs, and does not log a blank output', async () => {
    const wp = fakeWp({'wp/v2/themes': [nativeTheme('t', '1.0.0')]})
    const ctx = context(wp, lockedTheme, {t: {locked: '1.0.0', version: '1.0.0'}})
    await restoreThemes(ctx)
    expect(wp.post).not.toHaveBeenCalled()
    expect(ctx.log).not.toHaveBeenCalled()
    expect(ctx.warn).not.toHaveBeenCalled()
    wp.post.mockResolvedValue({output: ' '.repeat(3)})
    await restoreThemes(context(wp, new Map(), {t: {locked: '1.0.0', version: '1.0.0'}}))
    expect(wp.post).toHaveBeenCalledTimes(1)
  })

  it('explains the collisions the site refuses, singular and plural', async () => {
    const wp = fakeWp({'wp/v2/themes': [nativeTheme('t', '2.0.0')]})
    const before = {t: {locked: '1.0.0', version: '1.0.0'}}
    wp.post.mockRejectedValue(withResponse(422, {collisions: [{slug: 'a'}], error: 'unmanaged_plugins_present'}))
    await expect(restoring(restoreThemes, wp, new Map([['t', {locked: '2.0.0', version: '2.0.0'}]]), before)).rejects.toThrow(
      'The site rejected the rollback: a installed outside Loopress. Re-run with --force to take it over.',
    )
    wp.post.mockRejectedValue(withResponse(422, {collisions: [{slug: 'a'}, {slug: 'b'}], error: 'unmanaged_plugins_present'}))
    await expect(restoring(restoreThemes, wp, new Map([['t', {locked: '2.0.0', version: '2.0.0'}]]), before)).rejects.toThrow(
      'a, b installed outside Loopress. Re-run with --force to take them over.',
    )
    wp.post.mockRejectedValue(withResponse(500, {}))
    await expect(restoring(restoreThemes, wp, new Map([['t', {locked: '2.0.0', version: '2.0.0'}]]), before)).rejects.toThrow('boom')
  })
})

describe('restorePlugins', () => {
  it('switches off an endangered active plugin, syncs, then restores the active states and warns about the strays', async () => {
    let synced = false
    const wp = fakeWp({
      'wp/v2/plugins': () => (synced ? [nativePlugin('a', '1.0.0', 'inactive'), nativePlugin('b', '1', 'active')] : [nativePlugin('a', '2.0.0', 'active'), nativePlugin('stray', '1')]),
    })
    wp.post.mockImplementation(async () => {
      synced = true
      return {output: 'done'}
    })
    const current: ResourceState = new Map([
      ['a', {active: true, locked: '2.0.0', version: '2.0.0'}],
      ['stray', {active: true, version: '1'}],
    ])
    const before = {a: {active: true, locked: '1.0.0', version: '1.0.0'}, b: {active: false, locked: '1', version: '1'}}
    const ctx = context(wp, current, before)
    await restorePlugins(ctx)
    expect(wp.put.mock.calls).toEqual([
      ['wp/v2/plugins/a/a.php', {status: 'inactive'}],
      ['wp/v2/plugins/b/b.php', {status: 'inactive'}],
      ['wp/v2/plugins/a/a.php', {status: 'active'}],
    ])
    expect(ctx.log).toHaveBeenCalledWith('  ⊘ deactivating a')
    expect(ctx.log).toHaveBeenCalledWith('  ⊙ activating a')
    expect(ctx.warn).toHaveBeenCalledWith('Installed outside Loopress since that push, left as they are: stray.')
  })

  it('warns about a plugin missing after the run, by cause', async () => {
    const wp = fakeWp({'wp/v2/plugins': []})
    const current: ResourceState = new Map([['managed', {locked: '1', version: '1'}]])
    const ctx = context(wp, current, {managed: {locked: '1', version: '1'}, unmanaged: {version: '1'}})
    await restorePlugins(ctx)
    expect(ctx.warn).toHaveBeenCalledWith('managed is not installed after the Composer run, check `lps plugin status`.')
    expect(ctx.warn).toHaveBeenCalledWith('unmanaged could not be put back: it was installed outside Loopress, reinstall it by hand.')
  })

  it('on a timeout, says which plugins to switch back on', async () => {
    const wp = fakeWp({'wp/v2/plugins': [nativePlugin('a', '2.0.0'), nativePlugin('c', '2.0.0')]})
    wp.post.mockRejectedValue(new Error('slow', {cause: {name: 'TimeoutError'}}))
    const current: ResourceState = new Map([
      ['a', {active: true, locked: '2.0.0', version: '2.0.0'}],
      ['c', {active: true, locked: '2.0.0', version: '2.0.0'}],
    ])
    const before = {a: {locked: '1.0.0', version: '1.0.0'}, c: {locked: '1.0.0', version: '1.0.0'}}
    await expect(restoring(restorePlugins, wp, current, before)).rejects.toThrow(
      'slow The Composer run may still be in progress on the server. Once it is done, check `lps plugin status` and activate a, c if needed.',
    )
    const none = fakeWp({'wp/v2/plugins': []})
    none.post.mockRejectedValue(new Error('slow', {cause: {name: 'TimeoutError'}}))
    await expect(restoring(restorePlugins, none, new Map([['a', {locked: '2', version: '2'}]]), {})).rejects.toThrow(
      'slow The Composer run may still be in progress on the server. Once it is done, check `lps plugin status`.',
    )
  })

  it('on another error, reactivates what it switched off, retrying plugins whose dependencies come later', async () => {
    const wp = fakeWp({'wp/v2/plugins': [nativePlugin('a', '2.0.0'), nativePlugin('b', '2.0.0')]})
    wp.post.mockRejectedValue(new Error('composer failed'))
    const attempts: string[] = []
    wp.put.mockImplementation(async (path: string, body: {status: string}) => {
      attempts.push(`${path}:${body.status}`)
      if (path.includes('/a/') && body.status === 'active' && !attempts.includes('wp/v2/plugins/b/b.php:active')) throw new Error('needs b')
      return {}
    })
    const current: ResourceState = new Map([
      ['a', {active: true, locked: '2', version: '2'}],
      ['b', {active: true, locked: '2', version: '2'}],
    ])
    await expect(restoring(restorePlugins, wp, current, {a: {locked: '1', version: '1'}, b: {locked: '1', version: '1'}})).rejects.toThrow('composer failed')
    expect(attempts).toEqual([
      'wp/v2/plugins/a/a.php:inactive',
      'wp/v2/plugins/b/b.php:inactive',
      'wp/v2/plugins/a/a.php:active',
      'wp/v2/plugins/b/b.php:active',
      'wp/v2/plugins/a/a.php:active',
    ])
  })

  it('gives up when a round activates nothing', async () => {
    const wp = fakeWp({'wp/v2/plugins': [nativePlugin('a', '2.0.0')]})
    wp.post.mockRejectedValue(new Error('composer failed'))
    wp.put.mockImplementation(async (_path: string, body: {status: string}) => {
      if (body.status === 'active') throw new Error('cannot activate')
      return {}
    })
    await expect(restoring(restorePlugins, wp, new Map([['a', {active: true, locked: '2', version: '2'}]]), {a: {locked: '1', version: '1'}})).rejects.toThrow('cannot activate')
  })
})

describe('restoreComposer', () => {
  const composerJson = JSON.stringify({require: {'wpackagist-plugin/a': '^1.0'}})

  it('needs the snapshot composer.json', async () => {
    await expect(restoring(restoreComposer, fakeWp({}), new Map(), {})).rejects.toThrow('The snapshot has no composer.json.')
    await expect(restoring(restoreComposer, fakeWp({}), new Map(), {'composer.json': 3})).rejects.toThrow('The snapshot has no composer.json.')
  })

  it('syncs, sends the lock, logs the output and reports the drift', async () => {
    const wp = fakeWp({})
    wp.post.mockResolvedValue({
      lockDrift: [{from: '1.0.0', name: 'a', to: '1.1.0'}, {from: null, name: 'b', to: null}],
      output: ' out ',
    })
    const ctx = context(wp, new Map(), {'composer.json': composerJson, 'composer.lock': 'LOCK'}, true)
    await restoreComposer(ctx)
    const [path, body, options] = wp.post.mock.calls[0] as [string, {force: boolean; lock: null | string}, unknown]
    expect(path).toBe('loopress/v1/composer/sync')
    expect(body).toMatchObject({force: true, lock: 'LOCK'})
    expect(options).toEqual({timeoutMs: 600_000})
    expect(ctx.log).toHaveBeenCalledWith('Running Composer on the server, this can take a few minutes...')
    expect(ctx.log).toHaveBeenCalledWith('out')
    expect(ctx.warn).toHaveBeenCalledWith(
      "Composer resolved 2 packages to another version than the snapshot's composer.lock: a 1.0.0 -> 1.1.0, b (absent) -> (removed). Pin the versions in composer.json and push to get them back exactly.",
    )
  })

  it('sends no lock when the snapshot has none, and stays quiet without drift', async () => {
    const wp = fakeWp({})
    wp.post.mockResolvedValue({output: ''})
    const ctx = context(wp, new Map(), {'composer.json': composerJson})
    await restoreComposer(ctx)
    expect((wp.post.mock.calls[0] as unknown[])[1]).toMatchObject({force: false, lock: null})
    expect(ctx.log).toHaveBeenCalledTimes(1)
    expect(ctx.warn).not.toHaveBeenCalled()
  })
})

describe('lock edge cases', () => {
  it('reads a lock only from a string, and nothing from a JSON null', () => {
    const raw = lock([{name: 'a', version: '1'}])
    expect(lockedVersions([raw]).size).toBe(0)
    expect(lockedVersions('null').size).toBe(0)
    expect([...lockedVersions(raw)]).toEqual([['a', '1']])
  })

  it('records no active flag for a theme, and no locked version for an unmanaged one', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/lock': {composerLock: lock([{name: 'wpackagist-theme/t', version: '1'}])},
      'wp/v2/themes': [nativeTheme('t', '1', 'active'), nativeTheme('u', '2')],
    })
    expect([...(await themeLockState(wp as never))]).toStrictEqual([
      ['t', {locked: '1', version: '1'}],
      ['u', {version: '2'}],
    ])
  })

  it('reads each plugin slug from its own copies', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/lock': new Error('no lock', {cause: {response: {statusCode: 404}}}),
      'wp/v2/plugins': [nativePlugin('a', '1'), {...nativePlugin('solo', '9', 'inactive'), plugin: 'solo.php'}],
    })
    expect([...(await pluginLockState(wp as never))]).toStrictEqual([
      ['a', {active: true, version: '1'}],
      ['solo.php', {active: false, version: '9'}],
    ])
  })

  it('ignores a locked version that is not a string, and a current value that is not an entry', () => {
    const current: ResourceState = new Map<string, unknown>([['a', {locked: '2', version: '2'}], ['junk', 'nope']])
    expect(restoreIntent({a: {locked: 3, version: '1'}, b: {locked: 4, version: '1'}}, current)).toEqual({a: '1'})
    expect(packageDowngrades({current, snapshot: snapshotOf({a: {locked: '1', version: '1'}, junk: {locked: '1', version: '1'}})})).toEqual(['a 2 to 1'])
  })

  it('lists no downgrade for a package that is not installed now', () => {
    expect(packageDowngrades({current: new Map(), snapshot: snapshotOf({a: {locked: '1', version: '1'}})})).toEqual([])
  })
})

describe('restore edge cases', () => {
  it('runs Composer for a managed plugin whose installed version is not its lock, and not when both match', async () => {
    const wp = fakeWp({'wp/v2/plugins': [nativePlugin('a', '1.1', 'inactive')]})
    await restorePlugins(context(wp, new Map([['a', {active: false, locked: '1.0', version: '1.1'}]]), {a: {active: false, locked: '1.0', version: '1.0'}}))
    expect(wp.post).toHaveBeenCalledTimes(1)

    const same = fakeWp({'wp/v2/plugins': [nativePlugin('a', '1.0', 'inactive')]})
    await restorePlugins(context(same, new Map([['a', {active: false, locked: '1.0', version: '1.0'}]]), {a: {active: false, locked: '1.0', version: '1.0'}}))
    expect(same.post).not.toHaveBeenCalled()
  })

  it('runs Composer to install a snapshot package missing now, or to take over one installed outside Loopress', async () => {
    const gone = fakeWp({'wp/v2/plugins': []})
    await restorePlugins(context(gone, new Map(), {a: {locked: '1', version: '1'}}))
    expect(gone.post).toHaveBeenCalledTimes(1)

    const outside = fakeWp({'wp/v2/plugins': [nativePlugin('a', '1', 'inactive')]})
    await restorePlugins(context(outside, new Map([['a', {active: false, version: '1'}]]), {a: {active: false, locked: '1', version: '1'}}))
    expect(outside.post).toHaveBeenCalledWith('loopress/v1/composer/sync', {force: false, intent: {plugins: {a: '1'}}, lock: null}, {timeoutMs: 600_000})
  })

  it('switches off an active plugin installed outside Loopress before Composer takes it over', async () => {
    const wp = fakeWp({'wp/v2/plugins': [nativePlugin('a', '1')]})
    await restorePlugins(context(wp, new Map([['a', {active: true, version: '1'}]]), {a: {active: true, locked: '1', version: '1'}}))
    expect(wp.put.mock.calls).toEqual([['wp/v2/plugins/a/a.php', {status: 'inactive'}]])
    expect(wp.post).toHaveBeenCalledTimes(1)
  })

  it('keeps the error a Composer timeout wraps as its cause', async () => {
    const wp = fakeWp({'wp/v2/plugins': []})
    const timeout = new Error('slow', {cause: {name: 'TimeoutError'}})
    wp.post.mockRejectedValue(timeout)
    await expect(restoring(restorePlugins, wp, new Map([['a', {locked: '2', version: '2'}]]), {})).rejects.toHaveProperty('cause', timeout)
  })

  it('keeps the collision error as the cause of its explanation', async () => {
    const wp = fakeWp({'wp/v2/themes': []})
    const rejection = withResponse(422, {collisions: [{slug: 'a'}], error: 'unmanaged_plugins_present'})
    wp.post.mockRejectedValue(rejection)
    await expect(restoring(restoreThemes, wp, new Map(), {t: {locked: '1', version: '1'}})).rejects.toHaveProperty('cause', rejection)
  })

  it('warns only about plugins neither in the snapshot nor managed, all in one line', async () => {
    const wp = fakeWp({'wp/v2/plugins': [nativePlugin('a', '1')]})
    const current: ResourceState = new Map([
      ['a', {active: true, locked: '1', version: '1'}],
      ['managed', {active: true, locked: '1', version: '1'}],
      ['x', {active: true, version: '1'}],
      ['y', {active: true, version: '1'}],
      ['z', {active: true, version: '1'}],
    ])
    const ctx = context(wp, current, {z: {version: '1'}, a: {active: true, locked: '1', version: '1'}, managed: {active: true, locked: '1', version: '1'}, junk: 'nope'})
    await restorePlugins(ctx)
    expect(ctx.warn.mock.calls).toEqual([
      ['z could not be put back: it was installed outside Loopress, reinstall it by hand.'],
      ['managed is not installed after the Composer run, check `lps plugin status`.'],
      ['Installed outside Loopress since that push, left as they are: x, y.'],
    ])
    expect(wp.put).not.toHaveBeenCalled()
  })

  it('restores the active state of a single-file plugin from its own entry', async () => {
    const wp = fakeWp({'wp/v2/plugins': [nativePlugin('a', '1'), {...nativePlugin('solo', '1', 'inactive'), plugin: 'solo.php'}]})
    const ctx = context(wp, new Map([['a', {active: true, locked: '1', version: '1'}]]), {a: {active: true, locked: '1', version: '1'}, 'solo.php': {active: true, version: '1'}})
    await restorePlugins(ctx)
    expect(wp.put.mock.calls).toEqual([['wp/v2/plugins/solo.php', {status: 'active'}]])
  })

  it('stays quiet when nothing was installed outside Loopress, and does not log a blank Composer output', async () => {
    const wp = fakeWp({'wp/v2/plugins': [nativePlugin('a', '1', 'inactive'), nativePlugin('b', '1', 'inactive')]})
    wp.post.mockResolvedValue({output: '  \n'})
    const ctx = context(wp, new Map([['a', {active: false, locked: '2', version: '2'}]]), {a: {active: false, locked: '1', version: '1'}, b: {active: true, locked: '1', version: '1'}})
    await restorePlugins(ctx)
    expect(ctx.warn).not.toHaveBeenCalled()
    expect(ctx.log.mock.calls).toEqual([['Running Composer on the server, this can take a few minutes...'], ['  ⊙ activating b']])
    expect(wp.put.mock.calls).toEqual([['wp/v2/plugins/b/b.php', {status: 'active'}]])
  })

  it('does not refuse a theme rollback over an inactive or kept theme, and lists every theme it could not put back', async () => {
    const wp = fakeWp({'wp/v2/themes': [nativeTheme('kept', '1', 'active'), nativeTheme('old', '1')]})
    const ctx = context(wp, new Map([['kept', {locked: '1', version: '1'}], ['old', {locked: '1', version: '1'}]]), {
      kept: {locked: '1', version: '1'},
      x: {version: '1'},
      y: {version: '1'},
    })
    await restoreThemes(ctx)
    expect(wp.post).toHaveBeenCalledTimes(1)
    expect(ctx.warn).toHaveBeenCalledWith('Installed outside Loopress, could not be put back: x, y. Reinstall them by hand.')
  })

  it('composer: sends a null lock for one that is not a string, and logs no blank output', async () => {
    const wp = fakeWp({})
    wp.post.mockResolvedValue({output: ' \n '})
    const ctx = context(wp, new Map(), {'composer.json': JSON.stringify({require: {}}), 'composer.lock': 5})
    await restoreComposer(ctx)
    expect((wp.post.mock.calls[0] as unknown[])[1]).toStrictEqual({force: false, intent: expect.anything(), lock: null})
    expect(ctx.log.mock.calls).toEqual([['Running Composer on the server, this can take a few minutes...']])
  })
})

describe('restoreComposer on a local environment', () => {
  const composerJson = JSON.stringify({require: {'acme/lib': '^1.0'}, 'require-dev': {'acme/dev': '^2.0'}})

  it.each([
    {expected: {libraries: {'acme/dev': '^2.0', 'acme/lib': '^1.0'}, librariesDev: {'acme/dev': '^2.0'}}, type: 'local'},
    {expected: {libraries: {'acme/lib': '^1.0'}}, type: 'staging'},
  ])('sends the dev packages to a $type site only when it is local', async ({expected, type}) => {
    const wp = fakeWp({})
    await restoreComposer({...context(wp, new Map(), {'composer.json': composerJson}), environment: {type}})

    const [, body] = wp.post.mock.calls[0] as [string, {intent: Record<string, unknown>}]
    expect(body.intent).toMatchObject(expected)
    expect('librariesDev' in body.intent).toBe(type === 'local')
  })
})

describe('the order of plugin switches', () => {
  // WordPress writes `active_plugins` whole: two switches at the same time lose one of them.
  it('never sends two at the same time', async () => {
    let running = 0
    let most = 0
    let synced = false
    const slugs = ['a', 'b', 'c']
    const wp = fakeWp({
      'wp/v2/plugins': () => [
        ...slugs.map((slug) => nativePlugin(slug, synced ? '1.0.0' : '2.0.0', synced ? 'inactive' : 'active')),
        ...['x', 'y', 'z'].map((slug) => nativePlugin(slug, '1.0.0')),
      ],
    })
    wp.post.mockImplementation(async () => {
      synced = true
      return {output: ''}
    })
    wp.put.mockImplementation(async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => {
        setImmediate(resolve)
      })
      running -= 1
      return {}
    })
    const states = (version: string): Record<string, unknown> => {
      const all: Record<string, unknown> = {}
      for (const slug of slugs) all[slug] = {active: true, locked: version, version}
      for (const slug of ['x', 'y', 'z']) all[slug] = {active: false, locked: '1.0.0', version: '1.0.0'}
      return all
    }

    const current = new Map(Object.entries(states('2.0.0')))

    await restorePlugins(context(wp, current, states('1.0.0')))

    expect(wp.put).toHaveBeenCalledTimes(9)
    expect(most).toBe(1)
  })
})
