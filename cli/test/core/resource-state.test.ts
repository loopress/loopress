import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type WpClient} from '../../src/adapters/wordpress/wp-client.js'
import {compareStates, isEmptyDiff} from '../../src/core/diff-state.js'
import {getResourceStateProvider, RESOURCE_STATE_PROVIDERS, type ResourceStateProvider} from '../../src/core/resource-state.js'
import {composerLocalState, composerRemoteState, normalizeComposerState} from '../../src/resources/dependencies/composer-state.js'
import {answerThemes} from '../helpers/capabilities.js'

const labels = {left: 'remote', right: 'local'}
const noWarn = (): void => {}

function notFound(body?: string): Error {
  return new Error('Not Found', {cause: {response: {body, statusCode: 404}}})
}

// A stand-in for WpClient: every GET (paged or not) resolves to whatever `responses` maps the
// path to, or an empty list so providers that query endpoints this test doesn't care about
// stay silent. `getAll` here is a single lookup, not a real page walk (see wp-client.test.ts
// for the pagination itself).
function fakeWp(responses: Record<string, unknown>, overrides: Record<string, unknown> = {}): WpClient {
  const lookup = vi.fn(async (path: string) => {
    const themes = responses['wp/v2/themes'] as undefined | unknown[]
    if (path === 'loopress/v1/capabilities') return answerThemes(path, themes ?? [])
    return Object.hasOwn(responses, path) ? responses[path] : []
  })
  return {get: lookup, getAll: lookup, ...overrides} as unknown as WpClient
}

function provider(resource: string): ResourceStateProvider {
  const found = RESOURCE_STATE_PROVIDERS.find((p) => p.resource === resource)
  if (!found) throw new Error(`no provider for ${resource}`)
  return found
}

describe('resource-state providers', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-resource-state-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('snippet', () => {
    const snippetProvider = provider('snippet')

    it('matches a pulled PHP snippet on disk against the same snippet on the server', async () => {
      const remote = fakeWp({
        'loopress/v1/snippets': [
          {active: true, code: 'return 1;', id: 7, location: 'everywhere', name: 'Do a thing', type: 'php'},
        ],
      })

      // `snippet pull` re-adds the `<?php` opening tag on disk; the sidecar omits defaulted fields.
      writeFileSync(join(dir, '7-do-a-thing.php'), '<?php\n\nreturn 1;')
      writeFileSync(join(dir, '7-do-a-thing.json'), JSON.stringify({active: true, id: 7, location: 'everywhere', name: 'Do a thing', type: 'php'}))

      const diff = compareStates(await snippetProvider.remote(remote, noWarn, dir), await snippetProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('compares the description, a missing one reading as empty', async () => {
      const remote = fakeWp({
        'loopress/v1/snippets': [{active: false, code: 'x', description: 'Imported from somewhere', id: 3, name: 'S', type: 'js'}],
      })
      writeFileSync(join(dir, '3-s.js'), 'x')
      writeFileSync(join(dir, '3-s.json'), JSON.stringify({active: false, description: 'totally different', id: 3, name: 'S', type: 'js'}))

      const diff = compareStates(await snippetProvider.remote(remote, noWarn, dir), await snippetProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(false)

      writeFileSync(join(dir, '3-s.json'), JSON.stringify({active: false, description: 'Imported from somewhere', id: 3, name: 'S', type: 'js'}))
      const same = compareStates(await snippetProvider.remote(remote, noWarn, dir), await snippetProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(same)).toBe(true)
    })

    it('leaves out a site snippet whose location snippet pull refuses', async () => {
      const remote = fakeWp({'loopress/v1/snippets': [{active: false, code: '<p>x</p>', id: 5, location: 'after_paragraph', name: 'P', type: 'html'}]})

      const diff = compareStates(await snippetProvider.remote(remote, noWarn, dir), await snippetProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('flags a real code change', async () => {
      const remote = fakeWp({'loopress/v1/snippets': [{active: true, code: 'return 1;', id: 7, name: 'T', type: 'php'}]})
      writeFileSync(join(dir, '7-t.php'), '<?php\n\nreturn 2;')
      writeFileSync(join(dir, '7-t.json'), JSON.stringify({active: true, id: 7, name: 'T', type: 'php'}))

      const diff = compareStates(await snippetProvider.remote(remote, noWarn, dir), await snippetProvider.local(dir, noWarn), labels)

      expect(diff.changed.map((change) => change.id)).toEqual(['7'])
    })

    it('flags a real tags-only change (canonicalSnippet must not drop tags)', async () => {
      const remote = fakeWp({'loopress/v1/snippets': [{active: true, code: 'x', id: 1, name: 'T', tags: ['x'], type: 'php'}]})
      writeFileSync(join(dir, '1-t.php'), 'x')
      writeFileSync(join(dir, '1-t.json'), JSON.stringify({active: true, id: 1, name: 'T', tags: ['y'], type: 'php'}))

      const diff = compareStates(await snippetProvider.remote(remote, noWarn, dir), await snippetProvider.local(dir, noWarn), labels)

      expect(diff.changed[0]?.fields).toEqual(expect.arrayContaining([{from: 'x', kind: 'changed', path: 'tags.0', to: 'y'}]))
    })

    it('flags a real shortcodeAttributes-only change (canonicalSnippet must not drop them)', async () => {
      const remote = fakeWp({
        'loopress/v1/snippets': [{active: true, code: 'x', id: 1, name: 'T', shortcodeAttributes: ['a'], type: 'php'}],
      })
      writeFileSync(join(dir, '1-t.php'), 'x')
      writeFileSync(join(dir, '1-t.json'), JSON.stringify({active: true, id: 1, name: 'T', shortcodeAttributes: ['b'], type: 'php'}))

      const diff = compareStates(await snippetProvider.remote(remote, noWarn, dir), await snippetProvider.local(dir, noWarn), labels)

      expect(diff.changed[0]?.fields).toEqual(
        expect.arrayContaining([{from: 'a', kind: 'changed', path: 'shortcodeAttributes.0', to: 'b'}]),
      )
    })

    it('keys a local snippet with no id by its filename', async () => {
      writeFileSync(join(dir, 'draft.php'), 'x')
      writeFileSync(join(dir, 'draft.json'), JSON.stringify({active: false, name: 'Draft', type: 'php'}))

      const state = await snippetProvider.local(dir, noWarn)

      expect(state.keys().toArray()).toEqual(['local:draft.php'])
    })

    it('propagates a non-ENOENT error from loadSnippets instead of swallowing it', async () => {
      const filePath = join(dir, 'not-a-dir')
      writeFileSync(filePath, 'x')

      await expect(snippetProvider.local(filePath, noWarn)).rejects.toThrow()
    })
  })

  describe('route', () => {
    const apiProvider = provider('route')

    it('keys route files by their path-relative name, including nested folders', async () => {
      const remote = fakeWp({
        'loopress/v1/api-files': [
          {content: 'a', filename: 'ping'},
          {content: 'b', filename: 'invoice-pdf/[order_id]'},
        ],
      })

      writeFileSync(join(dir, 'ping.php'), 'a')
      mkdirSync(join(dir, 'invoice-pdf'))
      writeFileSync(join(dir, 'invoice-pdf', '[order_id].php'), 'b')

      const diff = compareStates(await apiProvider.remote(remote, noWarn, dir), await apiProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('actually populates state entries by filename (an empty-vs-empty match is not proof it works)', async () => {
      const remote = fakeWp({'loopress/v1/api-files': [{content: 'a', filename: 'ping'}]})

      const state = await apiProvider.remote(remote, noWarn, dir)

      expect([...state]).toEqual([['ping', 'a']])
    })
  })

  describe('hook', () => {
    const hookProvider = provider('hook')

    it('keys hook files by their path-relative name, including nested folders', async () => {
      const remote = fakeWp({
        'loopress/v1/hook-files': [
          {content: 'a', filename: 'cleanup-cron'},
          {content: 'b', filename: 'content/filters'},
        ],
      })

      writeFileSync(join(dir, 'cleanup-cron.php'), 'a')
      mkdirSync(join(dir, 'content'))
      writeFileSync(join(dir, 'content', 'filters.php'), 'b')

      const diff = compareStates(await hookProvider.remote(remote, noWarn, dir), await hookProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })
  })

  describe('page', () => {
    const pageProvider = provider('page')

    it('compares html, title and status by slug, ignoring the server-derived link', async () => {
      const remote = fakeWp({
        'loopress/v1/pages': [
          {html: '<p>a</p>', link: 'https://x.test/about/', slug: 'about', status: 'publish', title: 'About'},
          {html: '<p>old</p>', link: 'https://x.test/terms/', slug: 'terms', status: 'draft', title: 'Terms'},
          {html: '', link: 'https://x.test/gone/', slug: 'gone', status: 'draft', title: 'Gone'},
        ],
      })
      writeFileSync(join(dir, 'about.html'), '<!--\nstatus: publish\n-->\n<p>a</p>')
      writeFileSync(join(dir, 'terms.html'), '<p>new</p>')

      const diff = compareStates(await pageProvider.remote(remote, noWarn, dir), await pageProvider.local(dir, noWarn), labels)

      expect(diff.removed).toEqual(['gone'])
      expect(diff.changed.map((change) => change.id)).toEqual(['terms'])
    })

    it('fails the local side when the directory holds a non-.html file', async () => {
      writeFileSync(join(dir, 'x.php'), '<?php')

      await expect(pageProvider.local(dir, noWarn)).rejects.toThrow('only .html files are allowed')
    })
  })

  describe('form', () => {
    const formProvider = provider('form')

    it('keeps the whole plugin object and keys it by id', async () => {
      const object = {fields: {1: {type: 'text'}}, id: 55, settings: {form_title: 'Contact'}}
      const remote = fakeWp({'loopress/v1/forms': [object]})
      writeFileSync(join(dir, '55-contact.json'), JSON.stringify(object))

      const diff = compareStates(await formProvider.remote(remote, noWarn, dir), await formProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('ignores the modified / modified_gmt save timestamps', async () => {
      const remote = fakeWp({'loopress/v1/forms': [{id: 7, modified: '2026-02-02', modified_gmt: '2026-02-02', settings: {form_title: 'C'}}]})
      writeFileSync(join(dir, '7-c.json'), JSON.stringify({id: 7, modified: '1999-01-01', modified_gmt: '1999-01-01', settings: {form_title: 'C'}}))

      const diff = compareStates(await formProvider.remote(remote, noWarn, dir), await formProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('keys a local file with no id by its filename', async () => {
      writeFileSync(join(dir, 'draft.json'), JSON.stringify({settings: {form_title: 'Draft'}}))

      const state = await formProvider.local(dir, noWarn)

      expect(state.keys().toArray()).toEqual(['local:draft'])
    })

    it('drops a remote form with no id instead of keying it "undefined"', async () => {
      const remote = fakeWp({'loopress/v1/forms': [{settings: {form_title: 'No ID'}}]})

      const state = await formProvider.remote(remote, noWarn, dir)

      expect(state.keys().toArray()).toEqual([])
    })
  })

  describe('acf', () => {
    const acfProvider = provider('acf')

    it('namespaces ids by object type', async () => {
      const remote = fakeWp({'loopress/v1/acf/field-groups': [{key: 'group_1', title: 'Hero'}]})
      mkdirSync(join(dir, 'field-groups'))
      writeFileSync(join(dir, 'field-groups', 'group_1.json'), JSON.stringify({key: 'group_1', title: 'Hero'}))

      const state = await acfProvider.remote(remote, noWarn, dir)

      expect(state.keys().toArray()).toEqual(['field-groups/group_1'])

      const diff = compareStates(state, await acfProvider.local(dir, noWarn), labels)
      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('ignores the modified timestamp ACF stamps on every save', async () => {
      const remote = fakeWp({'loopress/v1/acf/field-groups': [{key: 'group_1', modified: 1_700_000_000, title: 'Hero'}]})
      mkdirSync(join(dir, 'field-groups'))
      writeFileSync(join(dir, 'field-groups', 'group_1.json'), JSON.stringify({key: 'group_1', modified: 1, title: 'Hero'}))

      const diff = compareStates(await acfProvider.remote(remote, noWarn, dir), await acfProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('drops an acf object with no key, both locally and remotely', async () => {
      mkdirSync(join(dir, 'field-groups'))
      writeFileSync(join(dir, 'field-groups', 'x.json'), JSON.stringify({title: 'No key'}))

      const localState = await acfProvider.local(dir, noWarn)
      expect(localState.keys().toArray()).toEqual([])

      const remote = fakeWp({'loopress/v1/acf/field-groups': [{title: 'No key either'}]})
      const remoteState = await acfProvider.remote(remote, noWarn, dir)
      expect(remoteState.keys().toArray()).toEqual([])
    })

    // A hand- or agent-written field leaves out the defaults the site stores for it.
    it('compares local files as the site would store them, through its normalize route', async () => {
      const stored = {fields: [{key: 'field_1', name: 'price', type: 'number', wrapper: {class: '', id: '', width: ''}}], key: 'group_1'}
      const post = vi.fn(async () => [stored])
      const wp = fakeWp({'loopress/v1/acf/field-groups': [stored]}, {post})
      mkdirSync(join(dir, 'field-groups'))
      const written = {fields: [{key: 'field_1', name: 'price', type: 'number'}], key: 'group_1'}
      writeFileSync(join(dir, 'field-groups', 'group_1.json'), JSON.stringify(written))

      const diff = compareStates(await acfProvider.remote(wp, noWarn, dir), await acfProvider.local(dir, noWarn, wp), labels)

      expect(post).toHaveBeenCalledExactlyOnceWith('loopress/v1/acf/normalize/field-groups', {objects: [written]})
      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('compares local files as written when the plugin has no normalize route yet', async () => {
      const wp = fakeWp({}, {post: vi.fn(async () => { throw notFound() })})
      mkdirSync(join(dir, 'field-groups'))
      writeFileSync(join(dir, 'field-groups', 'group_1.json'), JSON.stringify({key: 'group_1', title: 'Hero'}))

      const state = await acfProvider.local(dir, noWarn, wp)

      expect(state.get('field-groups/group_1')).toEqual({key: 'group_1', title: 'Hero'})
    })

    it('skips a local json file that is not a plain object (array, null, or scalar)', async () => {
      mkdirSync(join(dir, 'field-groups'))
      writeFileSync(join(dir, 'field-groups', 'arr.json'), '[1,2,3]')
      writeFileSync(join(dir, 'field-groups', 'nil.json'), 'null')
      writeFileSync(join(dir, 'field-groups', 'str.json'), '"nope"')
      writeFileSync(join(dir, 'field-groups', 'good.json'), JSON.stringify({key: 'group_1'}))
      const warnings: string[] = []

      const state = await acfProvider.local(dir, (message) => {
        warnings.push(message)
      })

      expect(state.keys().toArray()).toEqual(['field-groups/group_1'])
      expect(warnings).toHaveLength(3)
    })
  })

  describe('taxonomy', () => {
    it('compares the arguments, object_type included, by slug', async () => {
      const remote = fakeWp({'loopress/v1/taxonomies': [{args: {object_type: ['book']}, revision: 'rev-1', slug: 'genre'}]})
      writeFileSync(join(dir, 'genre.json'), JSON.stringify({object_type: ['book', 'post']}))

      const diff = compareStates(await provider('taxonomy').remote(remote, noWarn, dir), await provider('taxonomy').local(dir, noWarn), labels)

      expect(diff.changed.map((change) => change.id)).toEqual(['genre'])
    })
  })

  describe('pattern', () => {
    it('compares the arguments read from the HTML file header and body', async () => {
      const remote = fakeWp({
        'loopress/v1/patterns': [{args: {categories: ['banner'], content: '<p>Hi</p>\n', title: 'Hero'}, revision: 'rev-1', slug: 'hero'}],
      })
      writeFileSync(join(dir, 'hero.html'), '<!--\ntitle: Hero\ncategories: banner\n-->\n<p>Hi</p>\n')

      const diff = compareStates(await provider('pattern').remote(remote, noWarn, dir), await provider('pattern').local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })
  })

  describe('cpt', () => {
    const cptProvider = provider('cpt')

    it('compares the arguments by slug, ignoring the push revision', async () => {
      const remote = fakeWp({'loopress/v1/post-types': [{args: {public: true}, revision: 'rev-1', slug: 'book'}]})
      writeFileSync(join(dir, 'book.json'), JSON.stringify({public: true}))

      const diff = compareStates(await cptProvider.remote(remote, noWarn, dir), await cptProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('reports a post type only declared locally as added', async () => {
      writeFileSync(join(dir, 'movie.json'), JSON.stringify({public: false}))

      const diff = compareStates(await cptProvider.remote(fakeWp({}), noWarn, dir), await cptProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(false)
    })
  })

  describe('menu', () => {
    const menuProvider = provider('menu')

    it('namespaces menus by slug and reads the active theme locations under a fixed key', async () => {
      const remote = fakeWp({
        'loopress/v1/menu-locations': {primary: 'main'},
        'loopress/v1/menus': [{items: [], name: 'Main', slug: 'main', warnings: []}],
      })
      writeFileSync(join(dir, 'main.json'), JSON.stringify({items: [], name: 'Main', slug: 'main', warnings: []}))
      writeFileSync(join(dir, 'menu-locations.json'), JSON.stringify({primary: 'main'}))

      const state = await menuProvider.remote(remote, noWarn, dir)

      expect(state.keys().toArray().toSorted((a, b) => a.localeCompare(b))).toEqual(['menu-locations', 'menu/main'])
      expect(state.get('menu-locations')).toEqual({primary: 'main'})

      const diff = compareStates(state, await menuProvider.local(dir, noWarn), labels)
      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('ignores warnings: diagnostic only, never tracked configuration', async () => {
      const remote = fakeWp({
        'loopress/v1/menu-locations': {},
        'loopress/v1/menus': [{items: [], name: 'Main', slug: 'main', warnings: ['item 4 references a deleted page']}],
      })
      writeFileSync(join(dir, 'main.json'), JSON.stringify({items: [], name: 'Main', slug: 'main', warnings: []}))
      writeFileSync(join(dir, 'menu-locations.json'), JSON.stringify({}))

      const diff = compareStates(await menuProvider.remote(remote, noWarn, dir), await menuProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('drops a remote menu with no slug', async () => {
      const remote = fakeWp({
        'loopress/v1/menu-locations': {},
        'loopress/v1/menus': [{items: [], name: 'No slug', warnings: []}],
      })

      const state = await menuProvider.remote(remote, noWarn, dir)

      expect(state.keys().toArray()).toEqual([])
    })

    it('reads no locations like an empty map, on both sides', async () => {
      writeFileSync(join(dir, 'menu-locations.json'), '{}')

      expect((await menuProvider.local(dir, noWarn, fakeWp({}))).size).toBe(0)
      expect((await menuProvider.remote(fakeWp({'loopress/v1/menu-locations': {}, 'loopress/v1/menus': []}), noWarn, dir)).size).toBe(0)
    })

    it('falls back to a "local:" key for a local menu file with no, or an empty, slug', async () => {
      writeFileSync(join(dir, 'draft.json'), JSON.stringify({items: [], name: 'Draft', warnings: []}))
      writeFileSync(join(dir, 'blank.json'), JSON.stringify({items: [], name: 'Blank', slug: '', warnings: []}))

      const state = await menuProvider.local(dir, noWarn)

      expect(state.keys().toArray()).toEqual(expect.arrayContaining(['menu/local:draft', 'menu/local:blank']))
    })

    it('reads menu-locations.json as its own fixed "menu-locations" entry, separate from any menu', async () => {
      writeFileSync(join(dir, 'main.json'), JSON.stringify({items: [], name: 'Main', slug: 'main', warnings: []}))
      writeFileSync(join(dir, 'menu-locations.json'), JSON.stringify({footer: null, primary: 'main'}))

      const state = await menuProvider.local(dir, noWarn)

      expect(state.get('menu-locations')).toEqual({footer: null, primary: 'main'})
      expect(state.get('menu/main')).toEqual({items: [], name: 'Main', slug: 'main'})
    })
  })

  describe('theme-style', () => {
    const themeStylesProvider = provider('theme-style')
    const activeTheme = (extra: Record<string, unknown> = {}) => ({
      _links: {'wp:user-global-styles': [{href: 'https://example.com/wp-json/wp/v2/global-styles/7'}]},
      status: 'active',
      stylesheet: 'twentytwentyfour',
      theme_supports: {'block-templates': true},
      ...extra,
    })

    it('reads the active block theme Global Styles, keyed by stylesheet', async () => {
      const remote = fakeWp({
        'wp/v2/global-styles/7': {settings: {color: {palette: []}}, styles: {}},
        'wp/v2/themes': [activeTheme()],
      })

      const state = await themeStylesProvider.remote(remote, noWarn, dir)

      expect([...state]).toEqual([['twentytwentyfour', {settings: {color: {palette: []}}, styles: {}}]])
    })

    // A theme never customized in the Site Editor: nothing to track, so a project that tracks none
    // is not told the site has an extra "removed" entry.
    it('reads a theme without customization as no entry', async () => {
      const remote = fakeWp({'wp/v2/global-styles/7': {id: 7, settings: [], styles: []}, 'wp/v2/themes': [activeTheme()]})

      expect([...(await themeStylesProvider.remote(remote, noWarn, dir))]).toEqual([])
    })

    it('drops WordPress bookkeeping (id, _links) from the compared value', async () => {
      const remote = fakeWp({
        'wp/v2/global-styles/7': {_links: {self: [{href: 'x'}]}, id: 7, settings: {}, styles: {color: {text: 'red'}}},
        'wp/v2/themes': [activeTheme()],
      })

      const state = await themeStylesProvider.remote(remote, noWarn, dir)

      expect(state.get('twentytwentyfour')).toEqual({settings: {}, styles: {color: {text: 'red'}}})
    })

    it('rejects a classic active theme with a clear error instead of a raw REST failure', async () => {
      const remote = fakeWp({
        'wp/v2/themes': [{status: 'active', stylesheet: 'astra', theme_supports: {'block-templates': false}}],
      })

      await expect(themeStylesProvider.remote(remote, noWarn, dir)).rejects.toThrow(/classic theme/u)
    })

    it('matches a pulled file against the same active theme on the server', async () => {
      const remote = fakeWp({
        'wp/v2/global-styles/7': {settings: {color: {}}, styles: {}},
        'wp/v2/themes': [activeTheme()],
      })
      writeFileSync(join(dir, 'twentytwentyfour-global-styles.json'), JSON.stringify({settings: {color: {}}, styles: {}}))

      const diff = compareStates(await themeStylesProvider.remote(remote, noWarn, dir), await themeStylesProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('keys local files by the stylesheet slug parsed from the "<slug>-global-styles.json" filename', async () => {
      writeFileSync(join(dir, 'twentytwentyfour-global-styles.json'), JSON.stringify({settings: {}, styles: {color: {background: '#fff'}}}))

      const state = await themeStylesProvider.local(dir, noWarn)

      expect(state.keys().toArray()).toEqual(['twentytwentyfour'])
    })

    it('flags a real styles change', async () => {
      const remote = fakeWp({
        'wp/v2/global-styles/7': {settings: {}, styles: {color: {background: '#fff'}}},
        'wp/v2/themes': [activeTheme()],
      })
      writeFileSync(
        join(dir, 'twentytwentyfour-global-styles.json'),
        JSON.stringify({settings: {}, styles: {color: {background: '#000'}}}),
      )

      const diff = compareStates(await themeStylesProvider.remote(remote, noWarn, dir), await themeStylesProvider.local(dir, noWarn), labels)

      expect(diff.changed.map((change) => change.id)).toEqual(['twentytwentyfour'])
    })
  })

  describe('option', () => {
    const optionsProvider = provider('option')

    it('compares only the locally tracked names, fetched by GET /options/{name}', async () => {
      const remote = fakeWp({
        'loopress/v1/options/blogname': {autoload: 'yes', name: 'blogname', value: 'New'},
        // Not tracked locally: never fetched, and must never leak into either state.
        'loopress/v1/options/untracked_option': {autoload: 'yes', name: 'untracked_option', value: 'ignored'},
      })
      writeFileSync(join(dir, 'blogname.json'), JSON.stringify({autoload: 'yes', name: 'blogname', value: 'Old'}))

      const diff = compareStates(await optionsProvider.remote(remote, noWarn, dir), await optionsProvider.local(dir, noWarn), labels)

      expect(diff.changed.map((change) => change.id)).toEqual(['blogname'])
    })

    it('ignores the local-only readonly flag, it never shows up as drift', async () => {
      const remote = fakeWp({'loopress/v1/options/siteurl': {autoload: 'yes', name: 'siteurl', value: 'https://example.com'}})
      writeFileSync(join(dir, 'siteurl.json'), JSON.stringify({autoload: 'yes', name: 'siteurl', readonly: true, value: 'https://example.com'}))

      const diff = compareStates(await optionsProvider.remote(remote, noWarn, dir), await optionsProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('treats an "auto" autoload as equal to what WordPress reports, against the site only', async () => {
      const remote = fakeWp({'loopress/v1/options/big_option': {autoload: 'on', name: 'big_option', value: 'x'}})
      writeFileSync(join(dir, 'big_option.json'), JSON.stringify({autoload: 'auto-off', name: 'big_option', value: 'x'}))

      const site = await optionsProvider.remote(remote, noWarn, dir)
      const local = await optionsProvider.local(dir, noWarn)

      // remote() keeps the site's own value, so a snapshot or a two-site diff never reads "auto-off".
      expect(site.get('big_option')).toEqual({autoload: 'on', value: 'x'})
      const diff = compareStates(site, optionsProvider.matchSite?.(local, site) ?? local, labels)
      expect(isEmptyDiff(diff)).toBe(true)
    })

    it.each([
      ['on', 'yes'],
      ['yes', 'on'],
      ['off', 'no'],
      ['no', 'off'],
    ])('reads autoload "%s" in the file as equal to "%s" on the site (WordPress before 6.6 stores yes/no)', async (file, onSite) => {
      const remote = fakeWp({'loopress/v1/options/tagline': {autoload: onSite, name: 'tagline', value: 'x'}})
      writeFileSync(join(dir, 'tagline.json'), JSON.stringify({autoload: file, name: 'tagline', value: 'x'}))

      const site = await optionsProvider.remote(remote, noWarn, dir)
      const local = await optionsProvider.local(dir, noWarn)

      const diff = compareStates(site, optionsProvider.matchSite?.(local, site) ?? local, labels)
      expect(isEmptyDiff(diff)).toBe(true)
    })

    it('still reports an autoload the files decide when it differs from the site', async () => {
      const remote = fakeWp({'loopress/v1/options/big_option': {autoload: 'on', name: 'big_option', value: 'x'}})
      writeFileSync(join(dir, 'big_option.json'), JSON.stringify({autoload: 'off', name: 'big_option', value: 'x'}))

      const site = await optionsProvider.remote(remote, noWarn, dir)
      const local = await optionsProvider.local(dir, noWarn)

      const diff = compareStates(site, optionsProvider.matchSite?.(local, site) ?? local, labels)
      expect(isEmptyDiff(diff)).toBe(false)
    })

    it('reads an option with its declared refs, so post references compare as paths', async () => {
      const refs = {purchase_page: 'page'}
      const remote = fakeWp({
        [`loopress/v1/options/edd_settings?refs=${encodeURIComponent(JSON.stringify(refs))}`]: {
          autoload: 'yes',
          name: 'edd_settings',
          value: {purchase_page: 'checkout'},
        },
      })
      writeFileSync(join(dir, 'edd_settings.json'), JSON.stringify({autoload: 'yes', name: 'edd_settings', refs, value: {purchase_page: 'checkout'}}))

      const diff = compareStates(await optionsProvider.remote(remote, noWarn, dir), await optionsProvider.local(dir, noWarn), labels)

      expect(isEmptyDiff(diff)).toBe(true)
    })

    // A tracked option that no longer exists on this environment (never pushed here, or
    // deleted there) is left out of the remote map entirely, rather than erroring the whole
    // comparison: it reads as "added" (present locally, not on this site), the same signal a
    // file that was never pushed anywhere gets.
    it('treats a 404 for a tracked name as absent on that side, not a failure', async () => {
      const remote = {
        async get(path: string) {
          if (path === 'loopress/v1/options/ghost') throw notFound()
          throw new Error(`unexpected request: ${path}`)
        },
      } as unknown as WpClient
      writeFileSync(join(dir, 'ghost.json'), JSON.stringify({autoload: 'yes', name: 'ghost', value: 'x'}))

      const diff = compareStates(await optionsProvider.remote(remote, noWarn, dir), await optionsProvider.local(dir, noWarn), labels)

      expect(diff.added).toEqual(['ghost'])
    })

    it('does not swallow a non-404 error fetching an option', async () => {
      const remote = {
        async get(path: string) {
          if (path === 'loopress/v1/options/ghost') throw new Error('boom', {cause: {response: {statusCode: 500}}})
          throw new Error(`unexpected request: ${path}`)
        },
      } as unknown as WpClient
      writeFileSync(join(dir, 'ghost.json'), JSON.stringify({autoload: 'yes', name: 'ghost', value: 'x'}))

      await expect(optionsProvider.remote(remote, noWarn, dir)).rejects.toThrow('boom')
    })
  })
})

describe('getResourceStateProvider', () => {
  it('returns the matching provider', () => {
    expect(getResourceStateProvider('snippet').resource).toBe('snippet')
  })

  it('throws for an unknown resource', () => {
    expect(() => getResourceStateProvider('ghost')).toThrow(/No resource-state provider/u)
  })
})

describe('composer state', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-composer-state-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('compares composer.json and composer.lock as text', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/json': {composerJson: '{\n  "name": "acme/site"\n}\n'},
      'loopress/v1/composer/lock': {composerLock: '{\n  "packages": []\n}\n'},
    })

    writeFileSync(join(dir, 'composer.json'), '{\n  "name": "acme/site"\n}\n')
    writeFileSync(join(dir, 'composer.lock'), '{\n  "packages": []\n}\n')

    const diff = compareStates(await composerRemoteState(wp), await composerLocalState(dir), labels)

    expect(isEmptyDiff(diff)).toBe(true)
  })

  const lock = (version: string, extra: Record<string, unknown>, time: string) =>
    JSON.stringify({'content-hash': time, packages: [{name: 'a/b', 'published-time': time, time, version}], ...extra}, null, 4)
  const json = (php: string) => JSON.stringify({config: {platform: {php}}, name: 'acme/site', require: {'a/b': '^1.0'}}, null, 4)

  it('ignores the per-site platform metadata', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/json': {composerJson: json('8.5.13')},
      'loopress/v1/composer/lock': {composerLock: lock('1.0.0', {'platform-overrides': {php: '8.5.13'}, 'plugin-api-version': '2.9.0'}, 'x')},
    })
    writeFileSync(join(dir, 'composer.json'), json('8.5.11'))
    writeFileSync(join(dir, 'composer.lock'), lock('1.0.0', {'platform-overrides': {php: '8.5.11'}, 'plugin-api-version': '2.8.1'}, 'y'))

    const diff = compareStates(
      normalizeComposerState(await composerRemoteState(wp)),
      normalizeComposerState(await composerLocalState(dir)),
      labels,
    )

    expect(isEmptyDiff(diff)).toBe(true)
  })

  it('still reports a package version bump', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/json': {composerJson: json('8.5.13')},
      'loopress/v1/composer/lock': {composerLock: lock('1.1.0', {}, 'x')},
    })
    writeFileSync(join(dir, 'composer.json'), json('8.5.11'))
    writeFileSync(join(dir, 'composer.lock'), lock('1.0.0', {}, 'y'))

    const diff = compareStates(
      normalizeComposerState(await composerRemoteState(wp)),
      normalizeComposerState(await composerLocalState(dir)),
      labels,
    )

    expect(isEmptyDiff(diff)).toBe(false)
  })

  it('reports composer.lock present remotely but absent locally', async () => {
    const wp = fakeWp({
      'loopress/v1/composer/json': {composerJson: '{}'},
      'loopress/v1/composer/lock': {composerLock: '{}'},
    })
    writeFileSync(join(dir, 'composer.json'), '{}')

    const diff = compareStates(await composerRemoteState(wp), await composerLocalState(dir), labels)

    expect(diff.removed).toEqual(['composer.lock'])
  })

  it('treats a missing composer.lock as never-pushed, not a failure', async () => {
    const wp = {
      async get(path: string) {
        if (path === 'loopress/v1/composer/json') return {composerJson: '{}'}
        if (path === 'loopress/v1/composer/lock') throw notFound(JSON.stringify({error: 'composer.lock not found'}))
        throw new Error(`unexpected request: ${path}`)
      },
    } as unknown as WpClient

    const state = await composerRemoteState(wp)

    expect(state.keys().toArray()).toEqual(['composer.json'])
  })

  it('propagates a non-404 error fetching composer.lock', async () => {
    const wp = {
      async get(path: string) {
        if (path === 'loopress/v1/composer/json') return {composerJson: '{}'}
        if (path === 'loopress/v1/composer/lock') throw new Error('boom', {cause: {response: {statusCode: 500}}})
        throw new Error(`unexpected request: ${path}`)
      },
    } as unknown as WpClient

    await expect(composerRemoteState(wp)).rejects.toThrow('boom')
  })

  it('propagates a non-ENOENT error reading a local composer file', async () => {
    mkdirSync(join(dir, 'composer.json')) // a directory, not a file: EISDIR, unlike a merely-missing file

    await expect(composerLocalState(dir)).rejects.toThrow()
  })
})

describe('template and part providers', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-resource-state-templates-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const childTheme = {
    customized: ['templates/single', 'parts/footer', 'templates/archive'],
    parts: [{area: 'header', html: '<p/>', slug: 'header', title: 'Header'}],
    templates: [{html: '<p/>', slug: 'single', title: 'Single'}],
  }

  it('marks the templates edited in the Site Editor as customized, only for their own kind', async () => {
    const state = await provider('template').remote(fakeWp({'loopress/v1/child-theme': childTheme}), noWarn, dir)

    expect(Object.fromEntries(state)).toEqual({
      archive: {siteEditor: 'customized'},
      single: {html: '<p/>', siteEditor: 'customized', title: 'Single'},
    })
  })

  it('reads the parts the same way', async () => {
    const state = await provider('part').remote(fakeWp({'loopress/v1/child-theme': childTheme}), noWarn, dir)

    expect(Object.fromEntries(state)).toEqual({
      footer: {siteEditor: 'customized'},
      header: {area: 'header', html: '<p/>', title: 'Header'},
    })
  })

  it('reads local templates and parts keyed by slug', async () => {
    writeFileSync(join(dir, 'single.html'), '<!--\ntitle: Single\n-->\n<p/>')
    writeFileSync(join(dir, 'header.html'), '<p/>')

    expect(Object.fromEntries(await provider('template').local(dir, noWarn))).toEqual({
      header: {html: '<p/>'},
      single: {html: '<p/>', title: 'Single'},
    })
    expect(Object.fromEntries(await provider('part').local(dir, noWarn))).toEqual({
      header: {area: 'header', html: '<p/>', title: 'Header'},
      single: {area: 'uncategorized', html: '<p/>', title: 'Single'},
    })
  })

  it('refuses a local folder with a stray file', async () => {
    writeFileSync(join(dir, 'notes.txt'), 'x')

    await expect(provider('template').local(dir, noWarn)).rejects.toThrow('notes.txt')
    await expect(provider('part').local(dir, noWarn)).rejects.toThrow('notes.txt')
  })
})

describe('normalizeComposerState', () => {
  const json = (value: unknown) => `${JSON.stringify(value, null, 4)}\n`
  const normalized = (file: string, value: unknown) => normalizeComposerState(new Map([[file, typeof value === 'string' ? value : JSON.stringify(value)]])).get(file)

  it.each([
    ['drops the PHP platform and an emptied config', {config: {platform: {php: '8.1'}}, require: {}}, {require: {}}],
    ['keeps the other platform entries', {config: {platform: {'ext-gd': '1', php: '8.1'}}}, {config: {platform: {'ext-gd': '1'}}}],
    ['keeps the rest of the config', {config: {platform: {php: '8.1'}, 'sort-packages': true}}, {config: {'sort-packages': true}}],
    ['keeps a config with no platform as is', {config: {'sort-packages': true}}, {config: {'sort-packages': true}}],
    ['keeps a platform that is not an object', {config: {platform: 'x'}}, {config: {platform: 'x'}}],
    ['drops an empty config', {config: {}, name: 'a/b'}, {name: 'a/b'}],
    ['keeps a config that is not an object', {config: 'x'}, {config: 'x'}],
    [
      'drops the WordPress.org plugins and themes, like composer pull',
      {require: {'acme/lib': '^1', 'wpackagist-plugin/advanced-custom-fields': '6.8.1'}, 'require-dev': {'wpackagist-theme/twentytwenty': '*'}},
      {require: {'acme/lib': '^1'}},
    ],
    ['treats an empty require-dev as absent', {require: {'acme/lib': '^1'}, 'require-dev': {}}, {require: {'acme/lib': '^1'}}],
    ['keeps a require that is not an object', {require: 'x'}, {require: 'x'}],
  ])('composer.json: %s', (_name, input, expected) => {
    expect(normalized('composer.json', input)).toBe(json(expected))
  })

  it.each([
    [
      'drops the environment metadata and the package times',
      {'content-hash': 'h', packages: [{name: 'a', 'published-time': 't', time: 't', version: '1'}, 'odd'], 'packages-dev': [{name: 'b', time: 't'}], 'platform-overrides': {}, 'plugin-api-version': '2'},
      {packages: [{name: 'a', version: '1'}, 'odd'], 'packages-dev': [{name: 'b'}]},
    ],
    ['adds no package list the lock does not have', {'content-hash': 'h'}, {}],
    ['keeps a package list that is not an array', {packages: 'x'}, {packages: 'x'}],
  ])('composer.lock: %s', (_name, input, expected) => {
    expect(normalized('composer.lock', input)).toBe(json(expected))
  })

  it('keeps what is not a JSON object, or not text, as is', () => {
    expect(normalized('composer.json', '[1]')).toBe('[1]')
    expect(normalized('composer.lock', '{oops')).toBe('{oops')
    expect(normalizeComposerState(new Map([['composer.lock', null]])).get('composer.lock')).toBeNull()
  })
})
