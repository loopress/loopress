import {describe, expect, it} from 'vitest'

import type {InstalledPlugin, PluginManifest} from '../../../src/types/plugin.js'

import {planPlugins, planThemeVersions} from '../../../src/resources/dependencies/lockfile.js'
import {diffPlugins} from '../../../src/resources/dependencies/plugins.js'
import {diffThemes, type InstalledTheme} from '../../../src/resources/dependencies/themes.js'
import {lockManaging} from '../../helpers/composer-lock.js'

const plugin = (slug: string, version: string, active = true, file = `${slug}/${slug}.php`): InstalledPlugin => ({active, file, name: slug, slug, version})
const theme = (slug: string, version: string): InstalledTheme => ({active: false, slug, version})

// The plan of `lps plugin push` and `lps theme version push` reads the same changes as the
// `status` commands' diff, and says which plugins or themes it leaves as they are.
describe('planPlugins', () => {
  const installed = [
    plugin('kept', '1.0.0'),
    plugin('repinned', '1.0.0'),
    plugin('downgraded', '2.0.0'),
    plugin('switched-on', '1.0.0', false),
    plugin('switched-off', '1.0.0'),
    plugin('floating', '3.0.0'),
    plugin('collision', '1.0.0'),
    plugin('removed', '1.0.0'),
    plugin('untracked', '1.0.0'),
    plugin('hello-dolly', '1.7.2', true, 'hello-dolly/hello.php'),
    plugin('hello-dolly', '1.6', true, 'hello.php'),
  ]
  const manifest: PluginManifest = {
    collision: '1.0.0',
    downgraded: '1.0.0',
    floating: 'latest',
    'hello-dolly': '1.7.2',
    kept: '1.0.0',
    missing: '1.0.0',
    repinned: '1.1.0',
    'switched-off': {active: false, version: '1.0.0'},
    'switched-on': '1.0.0',
  }
  const managedSlugs = ['kept', 'repinned', 'downgraded', 'switched-on', 'switched-off', 'floating', 'removed', 'hello-dolly']
  const lock = lockManaging('plugin', ...managedSlugs)

  it('finds the changes diffPlugins finds, and the unchanged ones', async () => {
    const managed = new Set(managedSlugs)
    const {changes, diff} = await planPlugins(manifest, installed, lock, true)
    expect(diff).toEqual(diffPlugins(manifest, installed, managed))
    expect(changes.filter((change) => change.status !== 'changed')).toEqual([
      {id: 'floating', status: 'unchanged'},
      {id: 'hello-dolly', status: 'unchanged'},
      {id: 'kept', status: 'unchanged'},
      {id: 'missing', status: 'created'},
      {id: 'removed', status: 'removed'},
    ])
  })

  it('refuses a collision and a downgrade, unless --force', async () => {
    const {refused} = await planPlugins(manifest, installed, lock, false)
    expect(refused.map(({flag, id}) => [flag, id])).toEqual([['--force', 'collision'], ['--force', 'downgraded']])
  })
})

describe('planThemeVersions', () => {
  const installed = [theme('kept', '1.0.0'), theme('repinned', '1.0.0'), theme('downgraded', '2.0.0'), theme('floating', '3.0.0'), theme('collision', '1.0.0'), theme('removed', '1.0.0')]
  const manifest = {collision: '1.0.0', downgraded: '1.0.0', floating: 'latest', kept: '1.0.0', missing: '1.0.0', repinned: '1.1.0'}
  const managedSlugs = ['kept', 'repinned', 'downgraded', 'floating', 'removed', 'not-installed']
  const lock = lockManaging('theme', ...managedSlugs)

  it('finds the changes diffThemes finds, and the unchanged ones', async () => {
    const managed = new Set(managedSlugs)
    const {changes, diff} = await planThemeVersions(manifest, installed, lock, true)
    expect(diff).toEqual(diffThemes(manifest, installed, managed))
    expect(changes.filter((change) => change.status !== 'changed')).toEqual([
      {id: 'floating', status: 'unchanged'},
      {id: 'kept', status: 'unchanged'},
      {id: 'missing', status: 'created'},
      {id: 'not-installed', status: 'removed'},
      {id: 'removed', status: 'removed'},
    ])
  })

  it('refuses a collision and a downgrade, unless --force', async () => {
    const {refused} = await planThemeVersions(manifest, installed, lock, false)
    expect(refused.map(({flag, id}) => [flag, id])).toEqual([['--force', 'collision'], ['--force', 'downgraded']])
  })
})

describe('an unmanaged item matching its pin', () => {
  it('is a collision, planned as changed', async () => {
    const lock = lockManaging('plugin')
    const plugins = await planPlugins({foo: '1.0.0'}, [plugin('foo', '1.0.0')], lock, false)
    expect(plugins.diff.collisions.map(({slug}) => slug)).toEqual(['foo'])
    expect(plugins.changes).toEqual([{id: 'foo', status: 'changed'}])
    const themes = await planThemeVersions({foo: '1.0.0'}, [theme('foo', '1.0.0')], lockManaging('theme'), false)
    expect(themes.diff.collisions.map(({slug}) => slug)).toEqual(['foo'])
    expect(themes.changes).toEqual([{id: 'foo', status: 'changed'}])
  })
})

describe('what a refusal says', () => {
  it('tells a folder installed outside Loopress from a downgrade', async () => {
    const plugins = await planPlugins({down: '1.0.0', out: '1.0.0'}, [plugin('down', '2.0.0'), plugin('out', '1.0.0')], lockManaging('plugin', 'down'), false)
    const themes = await planThemeVersions({down: '1.0.0', out: '1.0.0'}, [theme('down', '2.0.0'), theme('out', '1.0.0')], lockManaging('theme', 'down'), false)

    const refused = [{flag: '--force', id: 'out', reason: 'installed outside Loopress'}, {flag: '--force', id: 'down', reason: 'downgrade'}]
    expect(plugins.refused).toEqual(refused)
    expect(themes.refused).toEqual(refused)
  })

  it('is empty with --force, and lists the changes by name either way', async () => {
    const plugins = await planPlugins({b: '1.0.0', c: '1.0.0'}, [plugin('b', '2.0.0')], lockManaging('plugin', 'a', 'b'), true)
    const themes = await planThemeVersions({b: '1.0.0', c: '1.0.0'}, [theme('b', '2.0.0')], lockManaging('theme', 'a', 'b'), true)

    const changes = [{id: 'a', status: 'removed'}, {id: 'b', status: 'changed'}, {id: 'c', status: 'created'}]
    expect(plugins).toMatchObject({changes, refused: []})
    expect(themes).toMatchObject({changes, refused: []})
  })
})

describe('a lock that manages an item the site no longer lists', () => {
  it('installs it again', async () => {
    const plugins = await planPlugins({gone: '1.0.0'}, [], lockManaging('plugin', 'gone'), false)
    const themes = await planThemeVersions({gone: 'latest'}, [], lockManaging('theme', 'gone'), false)

    expect(plugins).toMatchObject({changes: [{id: 'gone', status: 'created'}], diff: {toInstall: [{slug: 'gone', version: '1.0.0'}]}})
    expect(themes).toMatchObject({changes: [{id: 'gone', status: 'created'}], diff: {toInstall: [{slug: 'gone', version: 'latest'}]}})
  })
})
