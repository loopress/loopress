import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {quotePath} from '../../../src/resources/option/format.js'
import {matchEmptySidebars, optionStateProvider} from '../../../src/resources/option/state.js'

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

describe('an option a site refuses to hand out', () => {
  let dir: string
  const refusal = new Error('forbidden', {cause: {response: {body: JSON.stringify({error: 'Option holds "client_secret".'}), statusCode: 403}}})

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lps option's "))
    for (const name of ['gateway', 'plain']) writeFileSync(join(dir, `${name}.json`), JSON.stringify({autoload: 'on', name, value: 'local'}))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const site = (refuses: boolean) =>
    ({
      async get(path: string) {
        if (refuses && path.endsWith('/gateway')) throw refusal
        return {autoload: 'on', value: path.split('/').at(-1)}
      },
    }) as unknown as WpClient

  it('says how to untrack it in the directory it was read from', async () => {
    const warnings: string[] = []
    await optionStateProvider.remote(site(true), (message) => {
      warnings.push(message)
    }, dir)

    expect(warnings).toEqual([expect.stringContaining(`lps option rm gateway --local-only --path "${dir}"`)])
  })

  it('quotes the directory for the shell that reads it', () => {
    expect(quotePath('config/options')).toBe('config/options')
    expect(quotePath(String.raw`C:\work\option's`, 'win32')).toBe(String.raw`"C:\work\option's"`)
    expect(quotePath("/srv/$site's", 'linux')).toBe(String.raw`'/srv/$site'\''s'`)
    expect(quotePath("C:/$site's", 'win32')).toBe("'C:/$site''s'")
  })

  it('is left out of both sides of a comparison between two sites', async () => {
    const refusing = await optionStateProvider.remote(site(true), () => {}, dir)
    const serving = await optionStateProvider.remote(site(false), () => {}, dir)

    expect((optionStateProvider.matchPeer?.(serving, refusing) ?? serving).keys().toArray()).toEqual(['plain'])
    expect((optionStateProvider.matchPeer?.(refusing, serving) ?? refusing).keys().toArray()).toEqual(['plain'])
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

describe('empty sidebars', () => {
  const widgets = (value: unknown) => new Map([['sidebars_widgets', {autoload: 'on', value}]])

  it('takes the empty sidebars of the other side, never one that holds a widget', () => {
    expect(matchEmptySidebars('sidebars_widgets', {value: {a: [], b: ['block-1'], v: 3}}, {value: {c: [], d: ['block-2']}})).toEqual({value: {b: ['block-1'], c: [], v: 3}})
  })

  it('leaves any other option, and a value that is no list of sidebars, as it is', () => {
    expect(matchEmptySidebars('other', {value: {a: []}}, {value: {}})).toEqual({value: {a: []}})
    expect(matchEmptySidebars('sidebars_widgets', {value: 'x'}, {value: {a: []}})).toEqual({value: 'x'})
    expect(matchEmptySidebars('sidebars_widgets', {value: {a: []}}, {})).toEqual({value: {a: []}})
    // An option emptied to a list stays a list.
    expect(matchEmptySidebars('sidebars_widgets', {value: []}, {value: []})).toEqual({value: []})
  })

  it.each(['matchSite', 'matchBaseline'] as const)('%s reads a sidebar the site dropped as the site does', (method) => {
    const site = widgets({main: ['block-1']})

    expect(optionStateProvider[method]?.(widgets({gone: [], main: ['block-1']}), site)).toEqual(site)
    // A widget that is only on one side is a difference.
    const edited = widgets({gone: ['block-2'], main: []})
    expect(optionStateProvider[method]?.(edited, site)).toEqual(edited)
    expect(optionStateProvider[method]?.(widgets({gone: []}), new Map())).toEqual(widgets({gone: []}))
  })
})
