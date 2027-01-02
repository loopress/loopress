import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {activateExclusions} from '../../src/adapters/files/exclude.js'
import HookPull from '../../src/commands/hook/pull.js'
import HookPush from '../../src/commands/hook/push.js'
import RouteList from '../../src/commands/route/list.js'
import RoutePull from '../../src/commands/route/pull.js'
import RoutePush from '../../src/commands/route/push.js'
import {LoopressCommand} from '../../src/core/base.js'
import {API_FILES_RESOURCE, resourceListCommand, resourcePullCommand, resourcePushCommand, resourceRmCommand, restorePhpFiles} from '../../src/core/php-files-command.js'
import {resetListrInstances, titlesOf} from '../helpers/listr.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../helpers/listr.js')
  return createListrMock()
})

const {confirm} = vi.hoisted(() => ({confirm: vi.fn()}))
vi.mock('@inquirer/prompts', () => ({confirm}))

const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))

const php = (name: string): string => `<?php\n\ndeclare(strict_types=1);\n\nfinal class ${name} {}\n`
const NAMESPACE = 'loopress/v1/api-namespace'
const URL = 'https://acme.com'

// Hooks and routes share their classes.
type Commands = typeof RouteList | typeof RoutePull | typeof RoutePush
type RemoteFile = {content?: string; error?: string; filename: string; public?: boolean}

let dir: string
let site: {files: RemoteFile[]; namespace: unknown}
let post: ReturnType<typeof vi.fn>
let put: ReturnType<typeof vi.fn>

beforeEach(() => {
  resetListrInstances()
  confirm.mockReset()
  interactive.value = false
  dir = mkdtempSync(join(tmpdir(), 'lps-php-files-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  site = {files: [], namespace: 'loopress-api/v1'}
  post = vi.fn(async (_url: string, body: {files: Array<{filename: string}>; prune: string[]}) => ({files: body.files.map(({filename}) => ({filename})), pruned: body.prune}))
  put = vi.fn(async () => ({}))
})

afterEach(() => {
  rmSync(dir, {force: true, recursive: true})
})

function make<T extends Commands>(Command: T, argv: string[] = [], internals: Record<string, unknown> = {}) {
  const cmd = new Command(argv, fakeOclifConfig) as InstanceType<T>
  const get = vi.fn(async (url: string) => (url === NAMESPACE ? {namespace: site.namespace} : site.files))
  Object.assign(cmd, {
    async guardProductionPush() {/* tested on its own */},
    localConfig: {},
    async recordDeployment() {/* no cloud */},
    async reportPushToSite() {/* no push log */},
    siteConfig: makeEnv('staging', URL),
    wpClient: {get, post, put},
    ...internals,
  })
  const logs = silenceLogs(cmd)
  const lines = () => logs.log.mock.calls.map(([line]) => line)
  const warnings = () => logs.warn.mock.calls.map(([line]) => line)
  return {cmd, lines, warnings}
}

function writeRoute(name: string, content = php('Route')): void {
  mkdirSync(join(dir, 'routes'), {recursive: true})
  writeFileSync(join(dir, 'routes', `${name}.php`), content)
}

const routes = (): string[] => [join(dir, 'routes')]

describe('route and hook commands', () => {
  type Statics = {aliases?: string[]; args?: Record<string, {description?: string; required?: boolean}>; description: string; enableJsonFlag: boolean; examples: string[]; flags?: Record<string, {allowNo?: boolean; default?: unknown; description?: string}>}
  const statics = (Command: unknown): Statics => ({...(Command as Statics)})

  it('push: says what it takes, prunes by default', () => {
    const Push = statics(resourcePushCommand(API_FILES_RESOURCE))

    expect(Push).toMatchObject({description: 'Push REST routes to WordPress, removing the ones deleted locally', enableJsonFlag: true})
    expect(Push.args?.path?.description).toBe('Path to route directory (overrides project config)')
    expect(Push.examples).toEqual(['$ lps route push', '$ lps route push ./routes', '$ lps route push --no-prune'])
    expect(Object.keys(Push.flags ?? {})).toEqual(expect.arrayContaining(['dry-run', 'yes', 'prune']))
    expect(Push.flags?.prune).toMatchObject({allowNo: true, default: true, description: 'Delete server-side route files not present locally (default), --no-prune keeps them'})
  })

  it('pull: says what it takes', () => {
    const Pull = statics(resourcePullCommand(API_FILES_RESOURCE))

    expect(Pull).toMatchObject({description: 'Pull REST routes from WordPress', enableJsonFlag: true, examples: ['$ lps route pull', '$ lps route pull ./routes']})
    expect(Object.keys(Pull.flags ?? {})).toEqual(['dry-run', 'overwrite', 'yes'])
  })

  it('list: says what it takes', () => {
    expect(statics(resourceListCommand(API_FILES_RESOURCE))).toMatchObject({description: 'List REST routes on WordPress', enableJsonFlag: true, examples: ['$ lps route list']})
  })

  it('rm: needs a file, and still answers to `remove`', () => {
    const Rm = statics(resourceRmCommand(API_FILES_RESOURCE))

    expect(Rm).toMatchObject({aliases: ['route:remove'], description: 'Remove a REST route from WordPress', enableJsonFlag: true, examples: ['$ lps route rm hello', '$ lps route remove hello --yes']})
    expect(Rm.args?.filename).toMatchObject({description: 'The route file to remove, its slug without the .php extension (e.g. "hello" or "invoice-pdf/[order_id]")', required: true})
    expect(Object.keys(Rm.flags ?? {})).toEqual(['dry-run', 'yes'])
  })
})

describe('push', () => {
  it('says where it reads, checks each file by name and sends the new ones with no revision', async () => {
    writeRoute('hello')
    writeRoute('orders')
    const {cmd, lines} = make(RoutePush, routes())

    expect(await cmd.run()).toEqual({pruned: [], pushed: ['hello', 'orders'], status: 'success'})

    expect(lines()).toEqual([
      `Pushing REST routes to ${URL}`,
      `Routes path: ${join(dir, 'routes')}`,
      'Found 2 route files to push',
      'Pushed: hello',
      'Pushed: orders',
      'All REST routes pushed.',
    ])
    expect(titlesOf(0)).toEqual(['Push hello', 'Push orders'])
    expect(post.mock.calls).toEqual([['loopress/v1/api-files/batch', {
      files: [{content: php('Route'), expectedRevision: undefined, filename: 'hello'}, {content: php('Route'), expectedRevision: undefined, filename: 'orders'}],
      prune: [],
    }]])
  })

  it('counts the files that fail the local checks', async () => {
    writeRoute('hello', '<?php\n')
    writeRoute('orders', '<?php\n')

    await expect(make(RoutePush, routes()).cmd.run()).rejects.toMatchObject({message: '2 route files failed to push.'})
    expect(post).not.toHaveBeenCalled()
  })

  it('leaves the API namespace to routes: a hook push takes any `route.namespace` and sends none', async () => {
    writeRoute('hello')
    const {cmd} = make(HookPush, routes(), {localConfig: {route: {namespace: 'Bad Name'}}})

    await cmd.run()

    expect(put).not.toHaveBeenCalled()
  })

  it('sends every file when the site could not be read', async () => {
    writeRoute('hello')
    const {cmd} = make(RoutePush, [...routes(), '--no-prune'], {overwrite: true})
    site.files = undefined as never

    expect(await cmd.run()).toEqual({pruned: [], pushed: ['hello'], status: 'success'})
  })

  it('prunes with no file to send, when the others are already on the site', async () => {
    writeRoute('hello')
    site.files = [{content: php('Route'), filename: 'hello'}, {content: php('Old'), filename: 'old'}]
    const {cmd, lines} = make(RoutePush, routes(), {overwrite: true})

    expect(await cmd.run()).toEqual({pruned: ['old'], pushed: [], status: 'success'})

    expect(post).toHaveBeenCalledExactlyOnceWith('loopress/v1/api-files/batch', {files: [], prune: ['old']})
    expect(lines()).toContain('All REST routes pushed.')
  })

  it('says the routes are up to date when nothing differs, sending nothing', async () => {
    writeRoute('hello')
    site.files = [{content: php('Route'), filename: 'hello'}]
    const {cmd, lines} = make(RoutePush, routes(), {overwrite: true})

    await cmd.run()

    expect(post).not.toHaveBeenCalled()
    expect(lines().at(-1)).toBe('All REST routes already up to date.')
  })

  it('counts a namespace change as a push, even with every route already there', async () => {
    writeRoute('hello')
    site = {files: [{content: php('Route'), filename: 'hello'}], namespace: 'old/v1'}
    const {cmd, lines} = make(RoutePush, routes(), {overwrite: true})

    await cmd.run()

    expect(put).toHaveBeenCalledExactlyOnceWith(NAMESPACE, {namespace: 'loopress-api/v1'})
    expect(lines()).toContain('API namespace changed from old/v1 to loopress-api/v1')
    expect(lines().at(-1)).toBe('All REST routes pushed.')
  })

  it('changes nothing, the namespace included, when the undo point cannot be saved', async () => {
    writeRoute('hello')
    site.namespace = 'old/v1'
    mkdirSync(join(dir, '.loopress'))
    writeFileSync(join(dir, '.loopress', 'snapshots'), 'a file where the directory should be')
    const {cmd} = make(RoutePush, routes())

    await expect(cmd.run()).rejects.toThrow('Could not save the undo point of this push')

    expect(put).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('has no warnings on a route dry run', async () => {
    writeRoute('hello')
    const {cmd} = make(RoutePush, routes(), {dryRun: true})

    expect(await cmd.run()).toEqual({changes: [{id: 'hello', status: 'created'}], pruned: [], pushed: ['hello'], status: 'dry-run'})
  })

  describe('when the batch fails', () => {
    beforeEach(() => {
      writeRoute('hello')
      post.mockRejectedValue(new Error('boom', {cause: {response: {statusCode: 400}}}))
    })

    it('restores the namespace it changed', async () => {
      site.namespace = 'old/v1'
      const {cmd, warnings} = make(RoutePush, routes())

      await expect(cmd.run()).rejects.toThrow('boom')

      expect(put.mock.calls).toEqual([[NAMESPACE, {namespace: 'loopress-api/v1'}], [NAMESPACE, {namespace: 'old/v1', restore: true}]])
      expect(warnings()).toEqual(['The routes were not pushed: API namespace restored to old/v1'])
    })

    it('keeps the owner check on the restore when the batch may have landed', async () => {
      post.mockRejectedValue(new Error('timeout'))
      site.namespace = 'old/v1'
      const {cmd} = make(RoutePush, routes())

      await expect(cmd.run()).rejects.toThrow('timeout')

      expect(put).toHaveBeenLastCalledWith(NAMESPACE, {namespace: 'old/v1'})
    })

    it('says how to go on when the namespace cannot be restored', async () => {
      site.namespace = 'old/v1'
      put.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('down'))
      const {cmd, warnings} = make(RoutePush, routes())

      await expect(cmd.run()).rejects.toThrow('boom')

      expect(warnings()).toEqual(['The routes were not pushed and the API namespace could not be restored: it is still set by this push, run `lps route push` again or set it back to old/v1'])
    })

    it('leaves alone a namespace it did not change', async () => {
      const {cmd, warnings} = make(RoutePush, routes())

      await expect(cmd.run()).rejects.toThrow('boom')

      expect(put).not.toHaveBeenCalled()
      expect(warnings()).toEqual([])
    })
  })

  describe('pruning production', () => {
    const production = {siteConfig: makeEnv('production', URL)}

    beforeEach(() => {
      writeRoute('hello')
      site.files = [{content: php('Old'), filename: 'old'}]
    })

    it('counts the files it would delete in the refusal, outside a terminal', async () => {
      await expect(make(RoutePush, routes(), production).cmd.run()).rejects.toMatchObject({
        message: 'Pushing would prune 1 server-side route file but stdin is not a TTY. Re-run with --yes to confirm, or with --no-prune.',
      })
    })

    it('says the files stay when the prune is declined', async () => {
      interactive.value = true
      confirm.mockResolvedValue(false)
      const {cmd, lines} = make(RoutePush, routes(), production)

      expect(await cmd.run()).toMatchObject({pruned: [], pushed: ['hello']})

      expect(confirm).toHaveBeenCalledExactlyOnceWith({default: false, message: `Prune 1 route file on ${URL} not present locally: old?`})
      expect(lines()).toContain('Kept the server-side files, nothing pruned.')
    })
  })

  describe('a file added on the site since the last push', () => {
    beforeEach(async () => {
      writeRoute('hello')
      post = vi.fn(async () => {
        site.files = [{content: php('Route'), filename: 'hello'}]
        return {files: [{filename: 'hello'}], pruned: []};
      })
      await make(RoutePush, routes(), {projectId: 'acme'}).cmd.run()
      post.mockClear()
      site.files.push({content: php('Added'), filename: 'added'})
    })

    it('stops a push that would prune it', async () => {
      await expect(make(RoutePush, routes(), {projectId: 'acme'}).cmd.run()).rejects.toThrow(/added/u)
      expect(post).not.toHaveBeenCalled()
    })

    it('does not stop a push with --no-prune', async () => {
      await expect(make(RoutePush, [...routes(), '--no-prune'], {projectId: 'acme'}).cmd.run()).resolves.toMatchObject({pruned: []})
    })

    it('does not stop a push whose environment excludes it', async () => {
      activateExclusions({config: {environments: {staging: {exclude: ['routes/added.php']}}}, cwd: dir, envName: 'staging', honors: true})
      try {
        await expect(make(RoutePush, routes(), {projectId: 'acme'}).cmd.run()).resolves.toMatchObject({pruned: []})
      } finally {
        activateExclusions({config: {}, cwd: dir, envName: 'staging', honors: false})
      }
    })
  })
})

describe('pull', () => {
  const config = (): unknown => JSON.parse(readFileSync(join(dir, 'loopress.json'), 'utf8'))

  // `lps pull` runs every pull twice: a first pass that only plans, then the writes.
  class Aggregate extends RoutePull {
    static async firstPass(check: () => Promise<void>): Promise<string[]> {
      const seen: string[][] = []
      const {checkPlans} = LoopressCommand as unknown as {checkPlans(run: (refusals: string[]) => Promise<void>): Promise<void>}
      await checkPlans.call(LoopressCommand, async (refusals) => {
        seen.push(refusals)
        await check()
      })
      return seen.flat()
    }
  }

  beforeEach(async () => {
    // Ends any first pass of the test before, with nothing planned.
    await Aggregate.firstPass(async () => {/* plans nothing */})
  })

  it('says why a file was left out when the server gives no reason', async () => {
    site.files = [{filename: 'big'}]
    const {cmd, warnings} = make(RoutePull, routes())

    await cmd.run()

    expect(warnings()).toEqual(['Skipped big: the server did not return its content'])
  })

  it('writes the namespace of the site into loopress.json, in `route` and no longer in `api`', async () => {
    site.namespace = 'shop/v1'
    const {cmd, lines} = make(RoutePull, routes(), {localConfig: {api: {namespace: 'old/v1'}, rootDir: 'wp'}})

    await cmd.run()

    expect(config()).toEqual({rootDir: 'wp', route: {namespace: 'shop/v1'}})
    expect(lines().at(-1)).toBe('Set route.namespace to shop/v1 in loopress.json')
  })

  it('leaves loopress.json alone when the site answers no namespace', async () => {
    site.namespace = undefined

    await make(RoutePull, routes()).cmd.run()

    expect(existsSync(join(dir, 'loopress.json'))).toBe(false)
  })

  it('says what a dry run would set', async () => {
    site.namespace = 'shop/v1'
    const {cmd, lines} = make(RoutePull, routes(), {dryRun: true})

    await cmd.run()

    expect(lines().at(-1)).toBe('[dry-run] Would set route.namespace to shop/v1 in loopress.json')
    expect(existsSync(join(dir, 'loopress.json'))).toBe(false)
  })

  it('refuses to change a loopress.json Git does not hold', async () => {
    writeFileSync(join(dir, 'loopress.json'), '{"rootDir": "mine"}')
    site.namespace = 'shop/v1'

    await expect(make(RoutePull, routes()).cmd.run()).rejects.toThrow(/loopress\.json/u)

    expect(config()).toEqual({rootDir: 'mine'})
  })

  describe('inside `lps pull`', () => {
    beforeEach(() => {
      writeFileSync(join(dir, 'loopress.json'), '{"rootDir": "mine"}')
      site.namespace = 'shop/v1'
    })

    it('reports the refusal in the first pass, which writes nothing', async () => {
      const refusals = await Aggregate.firstPass(async () => {
        await expect(make(RoutePull, routes()).cmd.run()).rejects.toThrow()
      })

      expect(refusals).toEqual([expect.stringContaining('loopress.json')])
      expect(config()).toEqual({rootDir: 'mine'})
    })

    it('does not plan loopress.json again in the write pass', async () => {
      await Aggregate.firstPass(async () => {
        await make(RoutePull, routes(), {overwrite: true}).cmd.run()
      })
      expect(config()).toEqual({rootDir: 'mine'})

      await make(RoutePull, routes()).cmd.run()

      expect(config()).toEqual({route: {namespace: 'shop/v1'}})
    })

    it('plans it in the write pass when the first one could not', async () => {
      await Aggregate.firstPass(async () => {/* the namespace read failed */})

      await expect(make(RoutePull, routes()).cmd.run()).rejects.toThrow(/loopress\.json/u)

      expect(config()).toEqual({rootDir: 'mine'})
    })
  })

  it('reads no namespace for hooks', async () => {
    site.namespace = 'shop/v1'

    await make(HookPull, routes()).cmd.run()

    expect(existsSync(join(dir, 'loopress.json'))).toBe(false)
  })
})

describe('list', () => {
  it('puts the badges of a file on its line', async () => {
    site.files = [{filename: 'plain'}, {filename: 'open', public: true}, {error: 'too large', filename: 'big'}, {error: 'too large', filename: 'both', public: true}]
    const {cmd, lines} = make(RouteList)

    await cmd.run()

    expect(lines()).toEqual(['Found 4 route files:', '', '  plain', '  open  [PUBLIC]', '  big  (too large)', '  both  [PUBLIC]  (too large)', ''])
  })
})

describe('restorePhpFiles', () => {
  const log = vi.fn()

  const run = async (ids: string[], remove?: string[]): Promise<void> => {
    log.mockClear()
    const restore = restorePhpFiles({endpoint: 'loopress/v1/hook-files'})
    await restore({
      current: new Map([['changed', 'new'], ['same', 'kept']]),
      ids,
      log,
      snapshot: {beforeState: {changed: 'old', gone: 'back', same: 'kept'}},
      wp: {post},
      ...(remove && {remove}),
    } as unknown as Parameters<ReturnType<typeof restorePhpFiles>>[0])
  }

  it('sends the files that differ and the ones to delete in one batch', async () => {
    await run(['changed', 'gone', 'same'], ['added'])

    expect(post).toHaveBeenCalledExactlyOnceWith('loopress/v1/hook-files/batch', {files: [{content: 'old', filename: 'changed'}, {content: 'back', filename: 'gone'}], prune: ['added']})
    expect(log.mock.calls).toEqual([['Restored: changed'], ['Restored: gone'], ['Deleted: added']])
  })

  it('only deletes when every file is already as it was', async () => {
    await run(['same'], ['added'])

    expect(post).toHaveBeenCalledExactlyOnceWith('loopress/v1/hook-files/batch', {files: [], prune: ['added']})
  })

  it('sends an empty prune list when nothing is to delete', async () => {
    await run(['changed'])

    expect(post).toHaveBeenCalledExactlyOnceWith('loopress/v1/hook-files/batch', {files: [{content: 'old', filename: 'changed'}], prune: []})
  })

  it('sends nothing when nothing differs', async () => {
    await run(['same'])

    expect(post).not.toHaveBeenCalled()
  })
})
