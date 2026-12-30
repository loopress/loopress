import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {activateExclusions} from '../../../../src/adapters/files/exclude.js'
import {listSnapshots, readSnapshot} from '../../../../src/adapters/state/snapshot-store.js'
import Push from '../../../../src/commands/theme/child/push.js'
import {type ThemeCss} from '../../../../src/resources/child-theme/css.js'
import {type ChildTheme, type Part, type Template} from '../../../../src/resources/child-theme/format.js'
import {CHILD_THEME_RESOURCE, cssHashState} from '../../../../src/resources/child-theme/rollback.js'
import {childThemeSnapshotState} from '../../../../src/resources/child-theme/state.js'
import {makeCapabilities, stubCapabilities} from '../../../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../../../helpers/oclif.js'
import {makeEnv} from '../../../helpers/project-fixtures.js'

type Body = ThemeCss & {parts: Part[]; templates: Template[]}

const URL = 'https://acme.com'
const template = (slug: string, html = `<p>${slug}</p>`): Template => ({html, slug})
const part = (slug: string, html = `<p>${slug}</p>`): Part => ({area: 'uncategorized', html, slug, title: slug})

// A site that holds what the last push wrote, and reports its hashes like the plugin does.
describe('theme child push, against a site that keeps its child theme', () => {
  let dir: string
  let site: ChildTheme
  let writes: Body[]
  let reads: number

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-child-push-'))
    site = {active: true, assets: {}, css: {}, customized: [], exists: true, files: {}, generatedCurrent: true, outsideChanges: [], parent: 'bakery', parts: [], recorded: true, stylesheet: 'bakery-loopress', templates: []}
    writes = []
    reads = 0
  })

  afterEach(() => {
    activateExclusions({config: {}, cwd: dir, envName: 'staging', honors: false})
    rmSync(dir, {force: true, recursive: true})
  })

  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(dir, 'theme', path)), {recursive: true})
    writeFileSync(join(dir, 'theme', path), content)
  }

  const post = vi.fn(async (path: string): Promise<unknown> => {
    if (path.includes('activate')) {
      site.active = true
      return {active: site.stylesheet, changed: true, previous: 'bakery'}
    }

    return {}
  })

  const wpClient = {
    async get() {
      reads += 1
      return structuredClone(site)
    },
    post,
    async put(_path: string, body: Body) {
      writes.push(body)
      const css = [...cssHashState(body)].map(([id, hash]) => [id.slice('css/'.length), String(hash)] as const)
      const assets = body.assets.map(({content, path}) => [path, createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex')] as const)
      site = {...site, assets: Object.fromEntries(assets), css: Object.fromEntries(css), parts: body.parts, templates: body.templates}
      return structuredClone(site)
    },
  }

  function make(internals: Record<string, unknown> = {}, localConfig: Record<string, unknown> = {}) {
    post.mockClear()
    const cmd = new Push([], fakeOclifConfig)
    stubCapabilities(cmd)
    Object.assign(cmd, {
      localConfig: {rootDir: dir, ...localConfig},
      async recordDeployment() {/* no cloud */},
      async reportPushToSite() {/* no push log */},
      siteConfig: makeEnv('staging', URL),
      wpClient,
      ...internals,
    })
    const {log, warn} = silenceLogs(cmd)
    return {cmd, inSync: () => (cmd as unknown as {inSync: boolean}).inSync, lines: () => log.mock.calls.map(([line]) => line), warnings: () => warn.mock.calls.map(([line]) => line)}
  }

  it('prints JSON with --json', () => {
    expect(Push.enableJsonFlag).toBe(true)
  })

  it('writes everything once, then nothing while the project stays the same', async () => {
    write('templates/index.html', '<p>index</p>')
    write('parts/header.html', '<p>header</p>')
    write('css/style.css', '@font-face{font-family:a;src:url("a.woff2")}')
    write('css/a.woff2', 'font')

    const first = make()
    await first.cmd.run()
    const second = make()
    await second.cmd.run()

    expect(writes).toHaveLength(1)
    expect(first.inSync()).toBe(false)
    expect(first.lines().at(-1)).toBe('Child theme bakery-loopress written.')
    expect(second.inSync()).toBe(true)
    expect(second.lines().at(-1)).toBe('Child theme bakery-loopress already up to date.')
  })

  describe('writes again', () => {
    beforeEach(async () => {
      write('templates/index.html', '<p>index</p>')
      write('parts/header.html', '<p>header</p>')
      write('css/style.css', '@font-face{font-family:a;src:url("a.woff2")}')
      write('css/a.woff2', 'font')
      await make().cmd.run()
      writes = []
    })

    it.each<[string, () => void]>([
      ['a part changed', () => { write('parts/header.html', '<p>new</p>') }],
      ['the CSS changed', () => { write('css/style.css', '@font-face{font-family:b;src:url("a.woff2")}') }],
      ['the site lost an asset', () => { site.assets = {} }],
      ['the site has another asset', () => { site.assets = {...site.assets, 'assets/old.woff2': 'hash'} }],
      ['an asset was edited on the site', () => { site.assets = Object.fromEntries(Object.keys(site.assets ?? {}).map((path) => [path, 'edited'])) }],
      ['the site does not report its assets', () => { delete site.assets }],
      ['the child theme is gone', () => { site.exists = false }],
    ])('when %s', async (_name, change) => {
      change()

      await make().cmd.run()

      expect(writes).toHaveLength(1)
    })
  })

  it('activates the child theme when asked, which counts as a push even with every file there', async () => {
    write('templates/index.html', '<p>index</p>')
    await make().cmd.run()
    site.active = false

    const {cmd, inSync, lines, warnings} = make({}, {activateChildTheme: true})
    expect(await cmd.run()).toMatchObject({active: true})

    expect(writes).toHaveLength(1)
    expect(inSync()).toBe(false)
    expect(lines()).toContain("Activated bakery-loopress (was bakery), as loopress.json's activateChildTheme asks.")
    expect(warnings()).toEqual([])
  })

  it.each([
    ['is already active', {child: {active: true, exists: true, stylesheet: 'bakery-loopress'}}],
    ['is not reported by the site', {child: undefined}],
  ])('says nothing about activation on a dry run when the child theme %s', async (_name, theme) => {
    write('templates/index.html', '<p>index</p>')
    const {cmd, lines} = make({dryRun: true}, {activateChildTheme: true})
    const capabilities = makeCapabilities()
    stubCapabilities(cmd, {...capabilities, theme: {...capabilities.theme, ...theme}})

    await cmd.run()

    expect(lines().filter((line) => line?.includes('activate'))).toEqual([])
  })

  it('names the file that carries the URL of another environment', async () => {
    write('templates/index.html', '<a href="https://acme.test/a">a</a>')
    write('parts/header.html', '<a href="https://acme.test/b">b</a>')
    const {cmd, warnings} = make({projectEnvironments: [makeEnv('staging', URL), makeEnv('local', 'https://acme.test')]})

    await cmd.run()

    expect(warnings().join('\n')).toContain('templates/index')
    expect(warnings().join('\n')).toContain('parts/header')
  })

  it('names every block the site does not know', async () => {
    write('templates/index.html', '<p>index</p>')
    site.unknownBlocks = ['acme/one', 'acme/two']
    const {cmd, warnings} = make()

    await cmd.run()

    expect(warnings()[0]).toContain('their CSS will never load: acme/one, acme/two. ')
  })

  describe('parts and templates the environment excludes', () => {
    beforeEach(() => {
      write('templates/index.html', '<p>index</p>')
      write('parts/header-games.html', '<p>mine</p>')
      site.parts = [part('footer-games'), part('gone')]
      site.templates = [template('archive-games'), template('old')]
    })

    it('are sent back as the site has them, the rest of its files go', async () => {
      const exclude = ['theme/parts/*-games.html', 'theme/templates/*-games.html']
      activateExclusions({config: {environments: {staging: {exclude}}, rootDir: dir}, cwd: dir, envName: 'staging', honors: true})

      await make().cmd.run()

      expect(writes[0]?.parts).toEqual([part('footer-games')])
      expect(writes[0]?.templates.map(({slug}) => slug)).toEqual(['index', 'archive-games'])
    })

    it('are told from the one read of the site every push makes', async () => {
      await make().cmd.run()
      expect(reads).toBe(1)

      activateExclusions({config: {environments: {staging: {exclude: ['theme/parts/none.html']}}, rootDir: dir}, cwd: dir, envName: 'staging', honors: true})
      reads = 0
      await make().cmd.run()
      expect(reads).toBe(1)
    })
  })

  describe('the rollback snapshot', () => {
    beforeEach(() => {
      write('templates/index.html', '<p>index</p>')
    })

    it('holds the theme before and after, with no CSS before when the site reports none', async () => {
      delete site.css
      await make().cmd.run()

      const snapshot = await readSnapshot(dir, CHILD_THEME_RESOURCE, 'staging')
      expect(Object.keys(snapshot.beforeState)).toEqual(['stylesheet'])
      expect(new Set(Object.keys(snapshot.afterState))).toEqual(new Set(['stylesheet', 'templates/index']))
      expect(Object.keys(snapshot.payload ?? {})).toEqual(['afterCss'])
    })

    it('knows there was no CSS before when the site says so', async () => {
      await make().cmd.run()

      expect((await readSnapshot(dir, CHILD_THEME_RESOURCE, 'staging')).payload).toHaveProperty('beforeCss')
    })

    it.each([false, true])('cannot be saved when the site cannot be read, so the push writes nothing (--overwrite: %s)', async (overwrite) => {
      const {cmd} = make({overwrite, wpClient: {...wpClient, async get() { throw new Error('down'); }}})

      await expect(cmd.run()).rejects.toThrow('The site would refuse this push: down')

      expect(writes).toEqual([])
      await expect(readSnapshot(dir, CHILD_THEME_RESOURCE, 'staging')).rejects.toThrow()
    })

    it('is saved before the write, unfinished, with the CSS a rollback needs', async () => {
      const {cmd} = make({
        wpClient: {
          ...wpClient,
          async put(path: string, body: Body) {
            const saved = await readSnapshot(dir, CHILD_THEME_RESOURCE, 'staging')
            expect(Object.keys(saved.beforeState)).toEqual(['stylesheet'])
            expect(saved.payload).toHaveProperty('beforeCss')
            const answer = await wpClient.put(path, body)
            // What the push planned is what the site then holds.
            expect(saved.unfinished).toEqual({planned: Object.fromEntries(childThemeSnapshotState(site))})
            return answer
          },
        },
      })

      await cmd.run()

      const list = await listSnapshots(dir, CHILD_THEME_RESOURCE, 'staging')
      expect(list).toHaveLength(1)
      expect(list[0]).not.toHaveProperty('unfinished')
    })

    it('leaves none when the site refused the write, and keeps the unfinished one when it may have landed', async () => {
      const refuse = {...wpClient, async put() { throw new Error('refused'); }}
      await expect(make({wpClient: refuse}).cmd.run()).rejects.toThrow('refused')
      expect(await listSnapshots(dir, CHILD_THEME_RESOURCE, 'staging')).toEqual([])

      const timeout = {
        ...wpClient,
        async put(path: string, body: Body) {
          await wpClient.put(path, body)
          throw new Error('timeout')
        },
      }
      await expect(make({wpClient: timeout}).cmd.run()).rejects.toThrow('timeout')
      expect(await listSnapshots(dir, CHILD_THEME_RESOURCE, 'staging')).toMatchObject([{unfinished: true}])
    })

    it('stops the push before the write when it cannot be saved', async () => {
      writeFileSync(join(dir, '.loopress'), 'a file where the directory should be')

      await expect(make().cmd.run()).rejects.toThrow('Could not save the undo point of this push')

      expect(writes).toEqual([])
    })

    it('does not fail a push that landed when it cannot be saved', async () => {
      writeFileSync(join(dir, 'file'), '')
      const {cmd, warnings} = make()
      Object.defineProperty(cmd, 'siteSnapshots', {
        get() {
          throw new Error('disk full')
        },
      })

      await expect(cmd.run()).resolves.toMatchObject({status: 'success'})

      expect(warnings()).toEqual(['Could not save a rollback snapshot after this push: disk full'])
    })
  })
})
