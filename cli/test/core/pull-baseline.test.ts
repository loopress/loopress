import {mkdirSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLastSeen, writeLastSeen} from '../../src/adapters/state/last-seen.js'
import {type WpClient} from '../../src/adapters/wordpress/wp-client.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {commitLastSeen, type PendingSeen} from '../../src/core/pull-baseline.js'

// `site`: what the site holds. `files`: what the pull wrote, read back from `dirs`.
const sides = vi.hoisted(() => {
  const state: {dirs: string[]; files: Record<string, unknown>; site: Record<string, unknown>} = {dirs: [], files: {}, site: {}}
  return state
})
vi.mock('../../src/core/resource-state.js', () => ({
  getResourceStateProvider: () => ({
    async local(dir: string): Promise<ResourceState> {
      sides.dirs.push(dir)
      return new Map(Object.entries(sides.files))
    },
    remote: async (): Promise<ResourceState> => new Map(Object.entries(sides.site)),
  }),
}))

describe('commitLastSeen()', () => {
  let rootDir: string
  let warnings: string[]

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-pull-baseline-'))
    warnings = []
    Object.assign(sides, {dirs: [], files: {}, site: {}})
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  async function commit(resource: string, pulled: {keys: string[]; scope?: string}): Promise<Record<string, unknown> | undefined> {
    const pending: PendingSeen = new Map([[resource, {extraStateIds: new Set<string>(), keys: new Set(pulled.keys), ...(pulled.scope !== undefined && {scope: pulled.scope})}]])
    const warn = (message: string): void => {
      warnings.push(message)
    }

    const wp: Partial<WpClient> = {}
    await commitLastSeen({envName: 'test', rootDir, siteUrl: 'https://acme.com', warn, wp: wp as WpClient}, pending, join(rootDir, 'files', 'post_type'))
    const recorded = await readLastSeen(rootDir, resource, 'test')
    return recorded?.state && Object.fromEntries(recorded.state)
  }

  it('reads an ACF type back with every other type, any other resource from its own directory', async () => {
    await commit('acf', {keys: []})
    await commit('snippet', {keys: []})

    expect(sides.dirs).toEqual([join(rootDir, 'files'), join(rootDir, 'files', 'post_type')])
  })

  it('leaves the ACF types it did not pull as they were recorded, a new one unknown', async () => {
    await writeLastSeen(rootDir, 'acf', 'test', {keys: [], state: new Map()})
    sides.site = {'field_group/new': 1, 'post_type/book': 2}

    expect(await commit('acf', {keys: ['post_type/book'], scope: 'post_type/'})).toEqual({'post_type/book': 2})
    expect(await commit('acf', {keys: ['post_type/book']})).toEqual({'field_group/new': 1, 'post_type/book': 2})
  })

  it('records what a menu pull reads outside its scope, the locations', async () => {
    await writeLastSeen(rootDir, 'menu', 'test', {keys: [], state: new Map()})
    sides.site = {'location/primary': 'main', 'menu/main': {}}

    expect(await commit('menu', {keys: ['menu/main'], scope: 'menu/'})).toEqual({'location/primary': 'main', 'menu/main': {}})
  })

  it('records no baseline for a pulled Global Styles file with no customization, the site value for anything else', async () => {
    sides.site = {pulled: 'edited meanwhile', skipped: 'site'}

    expect(await commit('theme-style', {keys: ['pulled']})).toEqual({skipped: 'site'})
    expect(await commit('snippet', {keys: ['pulled']})).toEqual({pulled: 'edited meanwhile', skipped: 'site'})
  })

  it('only warns when the record cannot be written', async () => {
    // A directory in place of the record: EISDIR on every OS, where a file in its path is only ENOTDIR on POSIX.
    mkdirSync(join(rootDir, '.loopress', 'last-seen', 'snippet', 'test.json'), {recursive: true})

    await expect(commit('snippet', {keys: []})).rejects.toThrow('EISDIR')

    expect(warnings).toEqual([expect.stringMatching(/^Could not record what https:\/\/acme\.com holds for snippet: EISDIR/u)])
  })
})
