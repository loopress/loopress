import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import Push from '../../../src/commands/menu/push.js'
import {stubCapabilities} from '../../helpers/capabilities.js'
import {notFoundError} from '../../helpers/http-error.js'
import {outputsOf, resetListrInstances, titlesOf} from '../../helpers/listr.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../../helpers/listr.js')
  return createListrMock()
})

const URL = 'https://acme.com'
const item = (title: string) => ({children: [], title, type: 'page', url: null})
const menu = (slug: string, title = 'Home') => ({items: [item(title)], name: slug, slug})

describe('lps menu push, against a site', () => {
  let dir: string
  let menus: Array<Record<string, unknown>>
  let locations: Record<string, null | string>
  let written: Array<[string, unknown]>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-menu-push-run-'))
    mkdirSync(join(dir, 'menus'))
    menus = []
    locations = {}
    written = []
    resetListrInstances()
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const file = (name: string): string => join(dir, 'menus', name)
  const write = (name: string, content: unknown): void => { writeFileSync(file(name), typeof content === 'string' ? content : JSON.stringify(content)); }

  const wpClient = {
    async get(path: string) {
      if (path === 'loopress/v1/menus') return structuredClone(menus)
      if (path === 'loopress/v1/menu-locations') return {...locations}
      const found = menus.find(({slug}) => path === `loopress/v1/menus/${String(slug)}`)
      if (found) return structuredClone(found)
      throw notFoundError()
    },
    async post(path: string, body: Record<string, unknown>) {
      if (path !== 'loopress/v1/menus') return {}
      written.push([path, structuredClone(body)])
      const saved = {items: body.items, name: body.name, revision: 'rev-2', slug: body.slug, warnings: [] as string[]}
      menus = [...menus.filter(({slug}) => slug !== body.slug), saved]
      return saved
    },
    async put(path: string, body: Record<string, null | string>) {
      written.push([path, body])
      locations = {...locations, ...body}
      return locations
    },
  }

  function make(internals: Record<string, unknown> = {}) {
    const cmd = new Push([join(dir, 'menus')], fakeOclifConfig)
    stubCapabilities(cmd)
    Object.assign(cmd, {
      localConfig: {rootDir: dir},
      async recordDeployment() {/* no cloud */},
      async reportPushToSite() {/* no push log */},
      siteConfig: makeEnv('staging', URL),
      wpClient,
      ...internals,
    })
    const {log, warn} = silenceLogs(cmd)
    return {cmd, lines: () => log.mock.calls.map(([line]) => line), warnings: () => warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('menu'))}
  }

  it('prints JSON with --json', () => {
    expect(Push.enableJsonFlag).toBe(true)
  })

  it('pushes the menus first, then their locations, and says so', async () => {
    write('main.json', menu('main'))
    write('footer.json', menu('footer'))
    write('README.md', 'notes')
    write('menu-locations.json', {primary: 'main'})
    locations = {primary: null}
    const {cmd, lines} = make()

    expect(await cmd.run()).toEqual({path: join(dir, 'menus'), status: 'success'})

    expect(written.map(([path]) => path)).toEqual(['loopress/v1/menus', 'loopress/v1/menus', 'loopress/v1/menu-locations'])
    expect(written.at(-1)?.[1]).toEqual({primary: 'main'})
    expect(titlesOf(0)).toEqual(['Push footer.json', 'Push main.json'])
    expect(outputsOf(0)).toEqual(['Pushed: footer', 'Pushed: main'])
    expect(lines()).toEqual([
      `Pushing nav menus to ${URL}`,
      `Menus path: ${join(dir, 'menus')}`,
      'Found 2 menus to push',
      `Pushed: ${file('menu-locations.json')}`,
      'All nav menus pushed.',
    ])
  })

  it('writes nothing the second time', async () => {
    write('main.json', menu('main'))
    write('menu-locations.json', {primary: 'main'})
    locations = {primary: null}
    await make().cmd.run()
    written = []
    const {cmd, lines} = make()

    await cmd.run()

    expect(written).toEqual([])
    expect(lines().at(-1)).toBe('All nav menus already up to date.')
  })

  it('knows a menu by the slug in its file, whatever the file is called', async () => {
    write('a.json', menu('main'))
    write('b.json', menu('footer'))
    menus = [{...menu('main'), revision: 'rev-1', warnings: []}]

    await make().cmd.run()

    expect(written.map(([, body]) => body)).toEqual([expect.objectContaining({slug: 'footer'})])
  })

  it('pushes locations with no menu file, without a word about menus', async () => {
    write('menu-locations.json', {primary: 'main'})
    locations = {primary: null}
    const {cmd, lines} = make()

    await cmd.run()

    expect(lines().join('\n')).not.toContain('Found')
    expect(written).toEqual([['loopress/v1/menu-locations', {primary: 'main'}]])
  })

  it('sends an empty locations file as it is, with no warning', async () => {
    write('menu-locations.json', {})
    const {cmd, warnings} = make()

    await cmd.run()

    expect(written).toEqual([['loopress/v1/menu-locations', {}]])
    expect(warnings()).toEqual([])
  })

  it('names every location the active theme does not register', async () => {
    write('menu-locations.json', {old: 'main', older: 'main', primary: 'main'})
    locations = {primary: null}
    const {cmd, warnings} = make()

    await cmd.run()

    expect(warnings()).toEqual([`Skipping menu locations the active theme does not register: old, older. They stay in ${file('menu-locations.json')}.`])
    expect(written).toEqual([['loopress/v1/menu-locations', {primary: 'main'}]])
  })

  it('leaves out a file that is not JSON, pushes the others, and fails', async () => {
    write('broken.json', '{')
    write('main.json', menu('main'))
    const {cmd, warnings} = make()

    await expect(cmd.run()).rejects.toThrow('broken.json')

    expect(written).toHaveLength(1)
    expect(warnings().join('\n')).toContain(`Skipping "${file('broken.json')}": `)
  })

  it('joins the warnings the site answers with', async () => {
    write('main.json', menu('main'))
    const {cmd} = make({wpClient: {...wpClient, post: async () => ({warnings: ['one', 'two']})}})

    await cmd.run()

    expect(outputsOf(0)).toEqual(['Pushed: main (warning: one; two)'])
  })

  it('previews each change once on a dry run and writes nothing', async () => {
    write('main.json', menu('main', 'New'))
    write('menu-locations.json', {primary: 'main'})
    menus = [{...menu('main'), revision: 'rev-1', warnings: []}]
    locations = {primary: null}
    const {cmd, lines} = make({dryRun: true})

    expect(await cmd.run()).toMatchObject({changes: [{id: 'menu-locations', status: 'changed'}, {id: 'menu/main', status: 'changed'}], status: 'dry-run'})

    expect(written).toEqual([])
    expect(lines().filter((line) => line?.includes('menu-locations.json'))).toEqual([])
  })
})
