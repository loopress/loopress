import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {declaredListCommand, declaredPullCommand, declaredPushCommand, declaredRmCommand} from '../../src/core/declared-type-command.js'
import {CPT_SPEC, type DeclaredTypeSpec, META_SPEC, PATTERN_SPEC, ROLE_SPEC, TAXONOMY_SPEC} from '../../src/core/declared-type-format.js'
import {outputsOf, resetListrInstances, titlesOf} from '../helpers/listr.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../helpers/listr.js')
  return createListrMock()
})

const PERMALINKS = 'loopress/v1/options/permalink_structure'

type Remote = {args: Record<string, unknown>; revision: string; slug: string}

let dir: string
let remote: Remote[]
let permalinks: unknown
let post: ReturnType<typeof vi.fn>

beforeEach(() => {
  resetListrInstances()
  dir = mkdtempSync(join(tmpdir(), 'lps-declared-'))
  remote = []
  permalinks = '/%postname%/'
  post = vi.fn(async () => ({}))
})

afterEach(() => {
  rmSync(dir, {force: true, recursive: true})
})

function makePush(spec: DeclaredTypeSpec, internals: Record<string, unknown> = {}) {
  const Push = declaredPushCommand(spec, 'Push')
  const cmd = new Push([dir], fakeOclifConfig)
  const get = vi.fn(async (path: string) => {
    if (path === spec.endpoint) return remote
    if (path === PERMALINKS) return {value: permalinks}
    const found = remote.find(({slug}) => path === `${spec.endpoint}/${slug}`)
    if (found) return found
    throw new Error('not found', {cause: {response: {body: '', statusCode: 404}}})
  })
  Object.assign(cmd, {
    async guardProductionPush() {/* tested on its own */},
    localConfig: {},
    overwrite: true,
    async recordDeployment() {/* no cloud */},
    async reportPushToSite() {/* no push log */},
    siteConfig: makeEnv('staging', 'https://acme.com'),
    wpClient: {get, post},
    ...internals,
  })
  const logs = silenceLogs(cmd)
  return {
    cmd,
    lines: () => logs.log.mock.calls.map(([line]) => line),
    reads: () => get.mock.calls.map(([path]) => path),
    sent: () => post.mock.calls.filter(([path]) => path === spec.endpoint).map(([, body]): unknown => body),
    warnings: () => logs.warn.mock.calls.map(([line]) => line),
  }
}

const write = (name: string, content: string): void => {
  writeFileSync(join(dir, name), content)
}

describe('push', () => {
  it.each([false, true])('warns about an unknown post type argument, dry run %s', async (dryRun) => {
    write('book.json', '{"pubic": true}')
    const {cmd, sent, warnings} = makePush(CPT_SPEC, {dryRun})

    await cmd.run()

    expect(warnings().join('\n')).toContain('book.json: unknown argument(s) "pubic" (did you mean "public"?)')
    expect(sent()).toEqual(dryRun ? [] : [{args: {pubic: true}, expectedRevision: undefined, slug: 'book'}])
  })

  it('sends each file, conditional on the revision it read when the item exists', async () => {
    write('book.json', '{"label": "Books"}')
    write('movie.json', '{"label": "Movies"}')
    remote = [{args: {label: 'Old'}, revision: 'r1', slug: 'book'}]
    const {cmd, lines, sent, warnings} = makePush(CPT_SPEC)

    expect(await cmd.run()).toEqual({path: dir, pushed: ['book', 'movie'], status: 'success'})

    expect(outputsOf(0)).toEqual(['Pushed: book', 'Pushed: movie'])
    expect(sent()).toEqual([
      {args: {label: 'Books'}, expectedRevision: 'r1', slug: 'book'},
      {args: {label: 'Movies'}, expectedRevision: undefined, slug: 'movie'},
    ])
    expect(titlesOf(0)).toEqual(['Push book', 'Push movie'])
    expect(lines().at(-1)).toBe('All post types pushed.')
    expect(warnings()).toEqual([])
  })

  it('says everything is up to date when the site holds it already', async () => {
    write('book.json', '{"label": "Books"}')
    remote = [{args: {label: 'Books'}, revision: 'r1', slug: 'book'}]
    const {cmd, lines, sent} = makePush(CPT_SPEC)

    expect(await cmd.run()).toEqual({path: dir, pushed: [], status: 'success'})

    expect(sent()).toEqual([])
    expect(lines().at(-1)).toBe('All post types already up to date.')
  })

  it('says which item failed, and why', async () => {
    write('book.json', '{}')
    post.mockRejectedValue(new Error('reserved name'))
    const {cmd} = makePush(CPT_SPEC)

    await expect(cmd.run()).rejects.toThrow('1 post type failed to push.')

    expect(outputsOf(0)).toEqual(['Failed to push book: reserved name'])
  })

  describe('an item edited on the site while the push runs', () => {
    // The site edits `movie` while it answers the write of `book`.
    function pushTwo(overwrite: boolean, edited: boolean) {
      write('book.json', '{"label": "Books"}')
      write('movie.json', '{"label": "Movies"}')
      remote = ['book', 'movie'].map((slug) => ({args: {label: 'before'}, revision: 'r1', slug}))
      post = vi.fn(async (path: string, body: {args: Record<string, unknown>; slug: string}) => {
        if (path !== CPT_SPEC.endpoint) return {}
        remote = remote.map((item) => {
          if (item.slug === body.slug) return {...item, args: body.args, revision: 'r2'}
          return edited && body.slug === 'book' ? {...item, args: {label: 'edited'}, revision: 'r3'} : item
        })
        return {}
      })
      // No last-seen state on this machine: the outside-change check before the push has its own tests.
      const internals: Record<string, unknown> = {async guardOutsideEdits() {/* tested on its own */}, overwrite}
      return makePush(CPT_SPEC, internals)
    }

    const labels = () => Object.fromEntries(remote.map(({args, slug}) => [slug, args.label]))

    it('is not written, the push fails and names it, the other one is written', async () => {
      await expect(pushTwo(false, true).cmd.run()).rejects.toThrow('1 post type failed to push.')

      expect(labels()).toEqual({book: 'Books', movie: 'edited'})
      expect(outputsOf(0).join('\n')).toContain('post type "movie" changed on https://acme.com while this push ran')
    })

    it('is overwritten with --overwrite', async () => {
      await pushTwo(true, true).cmd.run()

      expect(labels()).toEqual({book: 'Books', movie: 'Movies'})
    })

    it('does not refuse a push nobody edited anything during', async () => {
      await pushTwo(false, false).cmd.run()

      expect(labels()).toEqual({book: 'Books', movie: 'Movies'})
    })
  })

  it('names on each task what a dry run would push when it could not compare', async () => {
    write('book.json', '{}')
    const task = {output: ''}
    const {cmd} = makePush(CPT_SPEC, {dryRun: true})

    await (cmd as unknown as {pushItem(item: {args: Record<string, unknown>; slug: string}, task: {output: string}): Promise<void>}).pushItem({args: {}, slug: 'book'}, task)

    expect(task.output).toBe('[dry-run] Would push: book')
    expect(post).not.toHaveBeenCalled()
  })

  describe('the URL of another environment', () => {
    const environments = {projectEnvironments: [makeEnv('staging', 'https://acme.com'), makeEnv('local', 'https://acme.test')]}

    it('is named by pattern, which carries markup', async () => {
      write('hero.html', '<a href="https://acme.test/shop">Shop</a>')
      const {cmd, warnings} = makePush(PATTERN_SPEC, environments)

      await cmd.run()

      expect(warnings()).toEqual([expect.stringContaining('patterns/hero')])
      expect(warnings()[0]).toContain('https://acme.test')
    })

    it('is left alone in the arguments of the other types', async () => {
      write('book.json', '{"description": "https://acme.test/shop"}')
      const {cmd, warnings} = makePush(CPT_SPEC, environments)

      await cmd.run()

      expect(warnings()).toEqual([])
    })
  })

  describe('the URLs a push breaks', () => {
    beforeEach(() => {
      write('book.json', '{"rewrite": {"slug": "new"}}')
      remote = [{args: {rewrite: {slug: 'old'}}, revision: 'r1', slug: 'book'}]
    })

    it('are found for a taxonomy, public by default', async () => {
      const {cmd} = makePush(TAXONOMY_SPEC)
      expect(await cmd.run()).toMatchObject({brokenUrls: [{path: '/old/'}]})
    })

    it('are none for a post type, not public by default', async () => {
      const {cmd} = makePush(CPT_SPEC)
      expect(await cmd.run()).not.toHaveProperty('brokenUrls')
    })

    it.each([undefined, null, 0])('are not guessed when the site answers %j as its permalinks', async (value) => {
      permalinks = value
      const {cmd, warnings} = makePush(TAXONOMY_SPEC)

      expect(await cmd.run()).toMatchObject({status: 'success'})
      expect(warnings()).toEqual([])
    })

    it.each([ROLE_SPEC, META_SPEC])('are not looked for in $plural, which have none', async (spec) => {
      write('book.json', '{"name": "Book"}')
      const {cmd, reads} = makePush(spec)

      expect(await cmd.run()).toEqual({path: dir, pushed: ['book'], status: 'success'})
      expect(reads()).not.toContain(PERMALINKS)
    })
  })
})

describe('pull', () => {
  it('never takes a file the site still has for an orphan', async () => {
    write('book.json', '{\n  "label": "Books"\n}\n')
    remote = [{args: {label: 'Books'}, revision: 'r1', slug: 'book'}]
    const Pull = declaredPullCommand(CPT_SPEC, 'Pull')
    const cmd = new Pull([dir], fakeOclifConfig)
    const {log} = silenceLogs(cmd)
    const {writeLastSeen} = await import('../../src/adapters/state/last-seen.js')
    await writeLastSeen(dir, 'cpt', 'staging', {keys: ['book']})
    Object.assign(cmd, {dryRun: true, localConfig: {rootDir: dir}, siteConfig: makeEnv('staging', 'https://acme.com'), wpClient: {get: async () => remote}})

    await cmd.run()

    expect(log.mock.calls.map(([line]) => line).filter((line) => line?.includes('remove'))).toEqual([])
  })
})

it('a pull names each item as it writes it', async () => {
  remote = [{args: {label: 'Books'}, revision: 'r1', slug: 'book'}, {args: {}, revision: 'r1', slug: 'movie'}]
  const Pull = declaredPullCommand(CPT_SPEC, 'Pull')
  const cmd = new Pull([dir], fakeOclifConfig)
  silenceLogs(cmd)
  Object.assign(cmd, {localConfig: {rootDir: dir}, siteConfig: makeEnv('staging', 'https://acme.com'), wpClient: {get: async () => remote}})

  await cmd.run()

  expect(titlesOf(0)).toEqual(['Pull book', 'Pull movie'])
})

describe('list', () => {
  it('names the capabilities Loopress grants to a built-in role, and nothing without any', async () => {
    const role = {conflict: false, count: 0, managed: true, source: 'wordpress'}
    const items = [
      {...role, grants: ['edit_posts', 'upload_files'], label: 'Editor', slug: 'editor'},
      {...role, grants: [], label: 'Author', slug: 'author'},
    ]
    const List = declaredListCommand(ROLE_SPEC, 'List', () => '')
    const cmd = new List([], fakeOclifConfig)
    const {log} = silenceLogs(cmd)
    Object.assign(cmd, {wpClient: {get: async () => items}})

    await cmd.run()

    expect(log.mock.calls).toEqual([['editor (Editor): WordPress, grants edit_posts, upload_files'], ['author (Author): WordPress']])
  })
})

it('every command prints JSON with --json', () => {
  const commands = [declaredPushCommand(CPT_SPEC, 'Push'), declaredPullCommand(CPT_SPEC, 'Pull'), declaredListCommand(CPT_SPEC, 'List', String), declaredRmCommand(CPT_SPEC, 'Remove', '')]

  expect(commands.map((Command) => (Command as unknown as {enableJsonFlag: boolean}).enableJsonFlag)).toEqual([true, true, true, true])
})

describe('the help of the commands', () => {
  type Statics = {aliases?: string[]; args: Record<string, {description?: string; required?: boolean}>; description: string; examples: string[]; flags: Record<string, unknown>}
  const statics = (Command: unknown): Statics => Command as Statics

  it('names the topic, the folder and the flags of the resource', () => {
    const Push = statics(declaredPushCommand(CPT_SPEC, 'Push post types'))
    expect(Push.args.path?.description).toBe('Path to the cpt directory (overrides project config)')
    expect(Push.description).toBe('Push post types')
    expect(Push.examples).toEqual(['$ lps cpt push'])
    expect(Object.keys(Push.flags)).toEqual(expect.arrayContaining(['dry-run', 'yes']))

    const Pull = statics(declaredPullCommand(CPT_SPEC, 'Pull post types'))
    expect(Pull.examples).toEqual(['$ lps cpt pull'])
    expect(Object.keys(Pull.flags)).toEqual(expect.arrayContaining(['dry-run', 'overwrite', 'yes']))

    expect(statics(declaredListCommand(CPT_SPEC, 'List', String)).examples).toEqual(['$ lps cpt list'])

    const Rm = statics(declaredRmCommand(CPT_SPEC, 'Remove', ''))
    expect(Rm.aliases).toEqual(['cpt:remove'])
    expect(Rm.args.slug).toMatchObject({description: 'The post type slug, its cpt/ file name without .json', required: true})
    expect(Rm.examples).toEqual(['$ lps cpt rm <slug>', '$ lps cpt remove <slug> --yes'])
    expect(Object.keys(Rm.flags)).toEqual(expect.arrayContaining(['dry-run', 'yes']))
  })
})
