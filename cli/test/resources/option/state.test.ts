import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {optionStateProvider} from '../../../src/resources/option/state.js'

describe('optionStateProvider.remote', () => {
  let dir: string
  const get = vi.fn(async (path: string) => ({autoload: 'on', value: `site ${path.split('/').at(-1)}`}))
  const wp = {get} as unknown as WpClient

  beforeEach(() => {
    get.mockClear()
    dir = mkdtempSync(join(tmpdir(), 'lps-option-state-'))
    writeFileSync(join(dir, 'tracked.json'), JSON.stringify({autoload: 'on', name: 'tracked', readonly: false, value: 'local'}))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('reads only the options tracked in the directory', async () => {
    const state = await optionStateProvider.remote(wp, () => {}, dir)

    expect(state).toEqual(new Map([['tracked', {autoload: 'on', value: 'site tracked'}]]))
  })

  it('also reads the named items no local file tracks, each one once', async () => {
    const state = await optionStateProvider.remote(wp, () => {}, dir, ['tracked', 'untracked'])

    expect(state.get('untracked')).toEqual({autoload: 'on', value: 'site untracked'})
    expect(get).toHaveBeenCalledTimes(2)
  })
})

describe('option refs in a snapshot', () => {
  let dir: string
  const refs = {'.': 'page'}
  const get = vi.fn(async (_path: string) => ({autoload: 'on', value: 'home'}))
  const wp = {get} as unknown as WpClient

  beforeEach(() => {
    get.mockClear()
    dir = mkdtempSync(join(tmpdir(), 'lps-option-refs-'))
    writeFileSync(join(dir, 'shop_page.json'), JSON.stringify({autoload: 'on', name: 'shop_page', refs, value: 'home'}))
    writeFileSync(join(dir, 'plain.json'), JSON.stringify({autoload: 'on', name: 'plain', value: 'x'}))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('saves the refs the files declare', async () => {
    expect(await optionStateProvider.snapshotPayload?.(dir)).toEqual({refs: {shop_page: refs}})
  })

  it('falls back to the core page pointers for the items no file names', async () => {
    expect(await optionStateProvider.snapshotPayload?.(dir, ['page_on_front', 'other', 'plain'])).toEqual({refs: {page_on_front: refs, shop_page: refs}})
  })

  it('reads the items of the snapshot with its refs, not those of the files', async () => {
    await optionStateProvider.remote(wp, () => {}, dir, ['gone', 'shop_page'], {refs: {gone: refs}})

    const query = `?refs=${encodeURIComponent(JSON.stringify(refs))}`
    expect(new Set(get.mock.calls.map(([path]) => path))).toEqual(new Set([
      `loopress/v1/options/gone${query}`,
      'loopress/v1/options/plain',
      'loopress/v1/options/shop_page',
    ]))
  })

  it('reads the empty refs PHP sends back as a list', async () => {
    await expect(optionStateProvider.remote(wp, () => {}, dir, ['gone'], {refs: []})).resolves.toHaveProperty('size', 3)
  })
})
