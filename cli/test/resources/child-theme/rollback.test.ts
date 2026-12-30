import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {describe, expect, it, vi} from 'vitest'

import {type Snapshot} from '../../../src/adapters/state/snapshot-store.js'
import {CHILD_THEME_ENDPOINT} from '../../../src/resources/child-theme/format.js'
import {cssBeforePush, cssHashState, restoreChildTheme, sha256} from '../../../src/resources/child-theme/rollback.js'

const css = (style: string, blocks: Array<{css: string; name: string}> = []) => ({assets: [], blocks, style})
const snapshotOf = (beforeState: Record<string, unknown>, payload?: Record<string, unknown>): Snapshot => ({
  afterState: {},
  beforeState,
  createdAt: '2026-01-01T00:00:00.000Z',
  environment: 'staging',
  ...(payload && {payload}),
  resource: 'theme-template',
})

describe('sha256', () => {
  it('hashes the UTF-8 bytes as hex', () => {
    expect(sha256('é')).toBe(createHash('sha256').update(Buffer.from('é', 'utf8')).digest('hex'))
    expect(sha256('é')).not.toBe(createHash('sha256').update(Buffer.from('é', 'latin1')).digest('hex'))
  })
})

describe('cssBeforePush', () => {
  const sent = css('body{}', [{css: 'p{}', name: 'core/paragraph'}])
  const older = css('html{}')
  const stateOf = (bundle: ReturnType<typeof css>, extra: Array<[string, unknown]> = []) => new Map([...cssHashState(bundle), ...extra])

  it('is unknown when the site reports no hashes, and no CSS when it reports no CSS file', () => {
    expect(cssBeforePush(stateOf(sent), false, snapshotOf({}, {afterCss: sent}))).toBeUndefined()
    expect(cssBeforePush(new Map([['templates/index', 'x']]), true, undefined)).toEqual({assets: [], blocks: [], style: ''})
  })

  it('takes the bundle of the previous snapshot whose hashes the site has exactly, ignoring other entries', () => {
    const previous = snapshotOf({}, {afterCss: sent, beforeCss: older})
    expect(cssBeforePush(stateOf(sent, [['templates/index', 'x']]), true, previous)).toEqual(sent)
    expect(cssBeforePush(stateOf(older), true, previous)).toEqual(older)
  })

  it('refuses a bundle whose assets are not the ones of the site, once some CSS is left out', () => {
    const bundle = {assets: [{content: 'QQ==', path: 'assets/a.woff2'}], blocks: [], style: 'a{}'}
    const before = (font: string) =>
      cssBeforePush(new Map(), true, snapshotOf({}, {afterCss: bundle}), {assets: {'assets/a.woff2': font}, outside: new Set(['style.css'])})

    expect(before(sha256('B'))).toBeUndefined()
    expect(before(sha256('A'))).toEqual({...bundle, style: ''})
  })

  it('is unknown when no bundle matches every hash, or none is kept', () => {
    const previous = snapshotOf({}, {afterCss: sent, beforeCss: 'broken'})
    // One file of the bundle, not all of them.
    const partial = new Map([['css/style.css', sha256('body{}')]])
    expect(cssBeforePush(partial, true, previous)).toBeUndefined()
    // Every file of the bundle, plus one it does not have.
    expect(cssBeforePush(stateOf(sent, [['css/blocks/core/image.css', 'h']]), true, previous)).toBeUndefined()
    // As many files, other contents.
    const edited = new Map([['css/blocks/core/paragraph.css', sha256('p{}')], ['css/style.css', 'other']])
    expect(cssBeforePush(edited, true, previous)).toBeUndefined()
    expect(cssBeforePush(stateOf(sent), true, undefined)).toBeUndefined()
    expect(cssBeforePush(stateOf(sent), true, snapshotOf({}))).toBeUndefined()
  })
})

describe('restoreChildTheme', () => {
  const fakeWp = (customized: string[] = [], stylesheet = 'parent-child') => ({
    get: vi.fn().mockResolvedValue({stylesheet}),
    put: vi.fn().mockResolvedValue({customized}),
  })

  it('writes back the files and the CSS of before the push in one PUT, skipping what has no file', async () => {
    const wp = fakeWp()
    const warn = vi.fn()
    const snapshot = snapshotOf(
      {
        'css/style.css': 'h',
        'parts/header': {html: '<p>h</p>', siteEditor: true, title: 'Header'},
        'parts/sidebar': {siteEditor: true},
        stylesheet: 'parent-child',
        'templates/index': {html: '<p>i</p>'},
        'templates/single': 'not a record',
        'weird/x': {html: '<p>w</p>'},
      },
      {afterCss: css('new{}'), beforeCss: css('old{}')},
    )
    await restoreChildTheme({ids: ['parts/header', 'parts/sidebar', 'templates/index', 'templates/single', 'weird/x', 'css/style.css'], snapshot, warn, wp} as never)

    expect(wp.get).toHaveBeenCalledWith(CHILD_THEME_ENDPOINT)
    expect(wp.put.mock.calls).toEqual([
      [
        CHILD_THEME_ENDPOINT,
        {
          assets: [],
          blocks: [],
          parts: [{html: '<p>h</p>', slug: 'header', title: 'Header'}],
          style: 'old{}',
          templates: [{html: '<p>i</p>', slug: 'index'}],
        },
        {retry: {limit: 0}},
      ],
    ])
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps the CSS that push sent when the snapshot has no earlier copy, and says so', async () => {
    const wp = fakeWp()
    const warn = vi.fn()
    await restoreChildTheme({ids: [], snapshot: snapshotOf({}, {afterCss: css('new{}')}), warn, wp} as never)

    expect(wp.put).toHaveBeenCalledWith(CHILD_THEME_ENDPOINT, {assets: [], blocks: [], parts: [], style: 'new{}', templates: []}, {retry: {limit: 0}})
    expect(warn).toHaveBeenCalledWith(
      'The theme CSS is not restored: this snapshot has no copy of the CSS the site had before that push (the first CSS push from this machine, ' +
        'or CSS pushed from somewhere else since). It keeps the CSS that push sent.',
    )
  })

  it('refuses a snapshot with no CSS at all, before writing', async () => {
    const wp = fakeWp()
    await expect(restoreChildTheme({ids: [], snapshot: snapshotOf({}), warn: vi.fn(), wp} as never)).rejects.toThrow(
      'This snapshot holds no copy of the theme CSS: restoring it would remove the CSS from the site.',
    )
    expect(wp.put).not.toHaveBeenCalled()
  })

  it('refuses the snapshot of another child theme', async () => {
    const wp = fakeWp([], 'other-child')
    const restoring = restoreChildTheme({ids: [], snapshot: snapshotOf({stylesheet: 'parent-child'}, {beforeCss: css('')}), warn: vi.fn(), wp} as never)
    await expect(restoring).rejects.toThrow(
      'This snapshot is of parent-child, the child theme of the active theme is now other-child: activate its parent again to roll it back.',
    )
    expect(wp.put).not.toHaveBeenCalled()
  })

  it('names the files a Site Editor copy still overrides', async () => {
    const wp = fakeWp(['templates/index', 'parts/header'])
    const warn = vi.fn()
    await restoreChildTheme({ids: [], snapshot: snapshotOf({stylesheet: 'parent-child'}, {beforeCss: css('')}), warn, wp} as never)

    expect(warn.mock.calls).toEqual([
      [
        'Edited in the Site Editor, their database copy still wins over the restored file: templates/index, parts/header. ' +
          'Clear their customizations in Appearance > Editor to see the restored version.',
      ],
    ])
  })
})
