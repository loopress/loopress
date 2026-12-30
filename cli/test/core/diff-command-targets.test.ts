import type * as oclif from '@oclif/core'

import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type sendCloudReport} from '../../src/adapters/cloud/cloud.js'
import {activateExclusions} from '../../src/adapters/files/exclude.js'
import {SITE_REQUEST_CONCURRENCY, WpClient} from '../../src/adapters/wordpress/wp-client.js'
import {configManager} from '../../src/config/project-config.manager.js'
import {DiffCommand, type DiffJson, type DiffSides, type DiffTarget, excludedFileFor, resourceDiffCommand, sharedReads} from '../../src/core/diff-command.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {type ResourceStateProvider} from '../../src/core/resource-state.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

// The colors as visible tags.
vi.mock('@oclif/core', async (importOriginal) => {
  const core = await importOriginal<typeof oclif>()
  return {...core, ux: {...core.ux, colorize: (color: string, text: string) => `<${color}>${text}</${color}>`}}
})

const cloud = vi.hoisted(() => ({reports: [] as Array<Parameters<typeof sendCloudReport>[0]>}))
vi.mock('../../src/adapters/cloud/cloud.js', () => ({
  async sendCloudReport(report: Parameters<typeof sendCloudReport>[0]) {
    cloud.reports.push(report)
  },
}))

type Internals = {
  composerTarget(sides: DiffSides): DiffTarget
  namespaceTarget(sides: DiffSides): DiffTarget
  providerTarget(provider: ResourceStateProvider, sides: DiffSides, dir?: string): DiffTarget
  report(targets: DiffTarget[], sides: DiffSides): Promise<DiffJson>
  reportDrift(result: DiffJson): Promise<void>
}

class TestDiff extends DiffCommand {
  async run(): Promise<DiffJson> {
    throw new Error('not used')
  }
}

const state = (entries: Record<string, unknown>): ResourceState => new Map(Object.entries(entries))
const site = (answers: Record<string, unknown>) => ({get: vi.fn(async (path: string) => answers[path])}) as unknown as WpClient

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lps-diff-targets-'))
  cloud.reports = []
})

afterEach(() => {
  activateExclusions({config: {}, cwd: dir, envName: 'staging', honors: false})
  rmSync(dir, {force: true, recursive: true})
  process.exitCode = undefined
})

function make(wp: WpClient = site({}), localConfig: Record<string, unknown> = {}) {
  const cmd = new TestDiff([], fakeOclifConfig)
  const logs = silenceLogs(cmd)
  Object.assign(cmd, {localConfig: {rootDir: dir, ...localConfig}, siteConfig: makeEnv('staging', 'https://acme.com'), wpClient: wp})
  const warnings = () => logs.warn.mock.calls.map(([line]) => line)
  const sides = (againstWp?: WpClient): DiffSides => ({
    againstWp,
    leftLabel: 'staging',
    rightHeading: againstWp ? 'production' : 'local files',
    rightLabel: againstWp ? 'production' : 'local',
    warn(message) {
      logs.warn(message)
    },
  })
  return {cmd: cmd as unknown as Internals, lines: () => logs.log.mock.calls.map(([line]) => line), sides, warnings}
}

const target = (title: string, left: Record<string, unknown>, right: Record<string, unknown> = {}, overrides: Partial<DiffTarget> = {}): DiffTarget => ({
  left: async () => state(left),
  resource: title.toLowerCase(),
  right: async () => state(right),
  title,
  ...overrides,
})

describe('the targets of a diff', () => {
  it('leaves what one site of --against refuses out of both', async () => {
    const answers = new Map([['a', 1]])
    const provider = {
      dirKind: 'option',
      async local() {
        return new Map()
      },
      matchPeer: (own: ResourceState, peer: ResourceState) => new Map([...own].filter(([id]) => peer.has(id))),
      async remote(wp: WpClient) {
        return wp === other ? new Map() : new Map(answers)
      },
      resource: 'option',
      title: 'Options',
    } as unknown as ResourceStateProvider
    const other = site({})
    const {cmd, sides} = make()
    const against = sides(other)

    const result = await cmd.report([cmd.providerTarget(provider, against)], against)

    expect(result.drift).toBe(false)
    expect(result.resources.option).toEqual({added: [], changed: [], removed: []})
  })

  const composer = (name: string) => site({'loopress/v1/composer/json': {composerJson: `{"name": "${name}"}`}, 'loopress/v1/composer/lock': {composerLock: '{}'}})

  it('reads Composer from the other site with --against, from the project otherwise', async () => {
    writeFileSync(join(dir, 'composer.json'), '{"name": "local"}')
    const {cmd, sides} = make(composer('left'))

    const against = cmd.composerTarget(sides(composer('right')))
    const local = cmd.composerTarget(sides())

    expect(against).toMatchObject({resource: 'composer', title: 'Composer'})
    expect(JSON.stringify([...(await against.left())])).toContain('left')
    expect(JSON.stringify([...(await against.right())])).toContain('right')
    expect(JSON.stringify([...(await local.right())])).toContain('local')
  })

  it('reads the API namespace from the other site with --against, from loopress.json otherwise', async () => {
    const namespace = (value: string) => site({'loopress/v1/api-namespace': {namespace: value}})
    const {cmd, sides} = make(namespace('left/v1'), {route: {namespace: 'local/v1'}})

    const against = cmd.namespaceTarget(sides(namespace('right/v1')))

    expect(against).toMatchObject({resource: 'api-namespace', title: 'API namespace'})
    expect(await against.left()).toEqual(state({namespace: 'left/v1'}))
    expect(await against.right()).toEqual(state({namespace: 'right/v1'}))
    expect(await cmd.namespaceTarget(sides()).right()).toEqual(state({namespace: 'local/v1'}))
  })

  describe('of a directory', () => {
    const provider = (overrides: Partial<ResourceStateProvider> = {}): ResourceStateProvider => ({
      dirKind: 'hook',
      fileExtension: '.php',
      local: async () => state({}),
      remote: async (wp) => state({read: await wp.get('hooks')}),
      resource: 'hook',
      title: 'Hooks',
      ...overrides,
    })
    const exclude = (): void => {
      activateExclusions({config: {environments: {staging: {exclude: ['hooks/games.php']}}, rootDir: dir}, cwd: dir, envName: 'staging', honors: true})
    }

    it('holds nothing back without an exclusion', () => {
      const {cmd, sides} = make()
      expect(cmd.providerTarget(provider(), sides())).toMatchObject({heldBackFrom: undefined, isHeldBack: undefined})
    })

    it('holds nothing back between two sites', () => {
      exclude()
      const {cmd, sides} = make()
      const against = sides(site({}))
      expect(cmd.providerTarget(provider(), against)).toMatchObject({heldBackFrom: undefined, isHeldBack: undefined})
    })

    it('holds back what the environment excludes, reading the site once for both sides', async () => {
      exclude()
      const wp = site({hooks: 'one'})
      const {cmd, sides} = make(wp)
      const local: ResourceStateProvider['local'] = async (_dir, _onWarn, client) => state({read: await client?.get('hooks')})
      const {heldBackFrom, isHeldBack, left, right} = cmd.providerTarget(provider({local}), sides())

      expect(await Promise.all([left(), right(), heldBackFrom?.()])).toEqual([state({read: 'one'}), state({read: 'one'}), state({read: 'one'})])
      expect(wp.get).toHaveBeenCalledOnce()
      expect([isHeldBack?.('games'), isHeldBack?.('other')]).toEqual([true, false])
    })

    it('lists the excluded files too in what it holds back from', async () => {
      exclude()
      const {isExcluded} = await import('../../src/adapters/files/exclude.js')
      const {cmd, sides} = make()
      const games = join(dir, 'hooks/games.php')
      const {heldBackFrom, right} = cmd.providerTarget(provider({local: async () => state(isExcluded(games) ? {} : {games: 1})}), sides())

      expect(await right()).toEqual(state({}))
      expect(await heldBackFrom?.()).toEqual(state({games: 1}))
    })

    it('fails naming the files it could not read, and passes any other warning on', async () => {
      const {cmd, sides, warnings} = make()
      const local: ResourceStateProvider['local'] = async (_dir, onWarn) => {
        for (const message of ['Skipping "a.json": not valid JSON', 'look here', 'Skipping "b.json": empty']) onWarn(message)
        return state({})
      }

      await expect(cmd.providerTarget(provider({local}), sides()).right()).rejects.toEqual(new Error('2 files could not be read: "a.json": not valid JSON, "b.json": empty'))
      expect(warnings()).toEqual(['look here'])
    })
  })
})

describe('the report of a diff', () => {
  const run = async (targets: DiffTarget[], againstWp?: WpClient) => {
    const {cmd, lines, sides, warnings} = make()
    const result = await cmd.report(targets, sides(againstWp))
    return {lines: lines(), result, warnings: warnings()}
  }

  const failing = (title: string, message: string): DiffTarget =>
    target(title, {}, {}, {
      async left() {
        throw new Error(message)
      },
    })

  it('colors each kind of line', async () => {
    const {lines} = await run([
      target('Hooks', {changed: {a: 1}, gone: 1}, {changed: {a: 2}, extra: 1}),
      target('Forms', {a: 1}, {a: 1}),
      target('ACF', {}, {}, {skip: true}),
      target('Menus', {held: 1}, {}, {isHeldBack: () => true}),
    ])

    expect(lines).toEqual([
      'Comparing <bold>staging</bold> <dim>→</dim> <bold>local files</bold>\n',
      '<bold>Hooks</bold>',
      '<green>  + extra</green>',
      '<red>  - gone</red>',
      '<yellow>  ~ changed</yellow>',
      '    ~ a: 1 → 2',
      '<bold>Forms</bold>  <dim>in sync</dim>',
      '<bold>Menus</bold>  <dim>in sync</dim>',
      '<bold>\nHeld back from staging (exclude in loopress.json), not compared</bold>',
      '<dim>  Menus: held</dim>',
      '<bold>ACF</bold>  <dim>not configured, skipped</dim>',
      '\n3 compared: 1 changed, 1 added, 1 removed',
      '<yellow>Drift detected.</yellow>',
    ])
  })

  it('says in green that everything is in sync, with no warning', async () => {
    const {lines, warnings} = await run([target('Forms', {a: 1}, {a: 1})])

    expect(lines.at(-1)).toBe('<green>Everything is in sync.</green>')
    expect(warnings).toEqual([])
  })

  it('shows failures in red, each on its line', async () => {
    const {lines} = await run([failing('Hooks', 'boom'), failing('Forms', 'bang')])

    expect(lines.slice(1)).toEqual([
      '<bold>Hooks</bold>  <red>error: boom</red>',
      '<bold>Forms</bold>  <red>error: bang</red>',
      '\n0 compared: 0 changed, 0 added, 0 removed',
      '<red>Some resources could not be compared; this run is inconclusive.</red>',
    ])
  })

  it('shows a shared failure in red, once', async () => {
    const {lines} = await run([failing('Hooks', 'down'), failing('Forms', 'down')])

    expect(lines[1]).toBe('<red>error (Hooks, Forms): down</red>')
    expect(lines).toHaveLength(4)
  })

  it('warns at the end about every resource the site cannot hold, with its fix when there is one', async () => {
    const missing = {reason: 'unused here'}
    const {lines, result, warnings} = await run([
      target('Hooks', {}, {}, {skip: true, unsupported: {fix: 'Install Loopress Full', missing, reason: 'hooks need Loopress Full'}}),
      target('Global Styles', {}, {}, {skip: true, unsupported: {missing, reason: 'the theme is a classic theme'}}),
      target('ACF', {}, {}, {skip: true}),
    ])

    expect(lines[1]).toBe('<bold>Hooks</bold>  <dim>hooks need Loopress Full, skipped</dim>')
    expect(warnings).toEqual([
      "Skipped, the site can't hold them, not compared:\n  Hooks: hooks need Loopress Full. Install Loopress Full.\n  Global Styles: the theme is a classic theme.",
    ])
    expect(result.resources).toEqual({
      acf: {added: [], changed: [], reason: 'not configured', removed: [], status: 'skipped'},
      'global styles': {added: [], changed: [], reason: 'the theme is a classic theme', removed: [], status: 'skipped'},
      hooks: {added: [], changed: [], reason: 'hooks need Loopress Full', removed: [], status: 'skipped'},
    })
  })

  it('holds back an item once, and never one the local files have', async () => {
    const {result} = await run([
      target('Hooks', {both: 1, games: 1, live: 1}, {live: 2}, {heldBackFrom: async () => state({games: 1, live: 2}), isHeldBack: () => true}),
    ])

    expect(result.resources.hooks).toMatchObject({changed: [{id: 'live'}], heldBack: ['both', 'games'], removed: []})
  })

  it.each([
    ['local files', undefined, '+++ a\tlocal\n'],
    ['the other site', site({}), '+++ a\tproduction (site)\n'],
  ])('names both sides of a text change, against %s', async (_name, againstWp, right) => {
    const {result} = await run([target('Routes', {a: 'one'}, {a: 'two'})], againstWp)

    expect(result.resources.routes?.changed[0]?.patch).toContain('--- a\tstaging (site)\n')
    expect(result.resources.routes?.changed[0]?.patch).toContain(right)
  })

  it('reads a few resources at a time', async () => {
    let active = 0
    let most = 0
    const slow = async (): Promise<ResourceState> => {
      active += 1
      most = Math.max(most, active)
      await new Promise((resolve) => {
        setTimeout(resolve, 1)
      })
      active -= 1
      return state({})
    }

    await run(Array.from({length: SITE_REQUEST_CONCURRENCY * 3}, (_, index) => target(`R${index}`, {}, {}, {left: slow})))

    expect(most).toBe(SITE_REQUEST_CONCURRENCY)
  })
})

describe('the drift report sent to the console', () => {
  const nothing = {added: [], changed: [], removed: []}
  const send = async (resources: DiffJson['resources'], drift: boolean): Promise<unknown> => {
    await make().cmd.reportDrift({drift, left: 'staging', resources, right: 'local'})
    expect(cloud.reports).toEqual([expect.objectContaining({environment: expect.objectContaining({name: 'staging'}), path: '/drift-reports'})])
    return cloud.reports[0]?.body()
  }

  it('names each item with how it differs, never what it holds', async () => {
    process.exitCode = 1

    expect(await send({hook: {added: ['a'], changed: [{id: 'c', patch: 'secret'}], removed: ['b']}}, true)).toEqual({
      exitCode: 1,
      items: [{change: 'added', id: 'a', resource: 'hook'}, {change: 'removed', id: 'b', resource: 'hook'}, {change: 'changed', id: 'c', resource: 'hook'}],
      status: 'drift',
      url: 'https://acme.com',
    })
  })

  it('is clean when nothing differs', async () => {
    expect(await send({hook: nothing}, false)).toEqual({exitCode: 0, items: [], status: 'clean', url: 'https://acme.com'})
  })

  it('is inconclusive as soon as one resource could not be compared', async () => {
    expect(await send({form: {...nothing, error: 'boom'}, hook: nothing}, true)).toMatchObject({status: 'inconclusive'})
  })
})

describe('resourceDiffCommand', () => {
  it('prints JSON with --json, and compares the API namespace with the routes only', async () => {
    const resources: string[][] = []
    for (const resource of ['route', 'hook']) {
      const Command = resourceDiffCommand(resource, {description: `Diff ${resource}`, pathNoun: 'directory'}) as unknown as (new (argv: string[], config: oclif.Config) => DiffCommand) & {enableJsonFlag: boolean}
      expect(Command.enableJsonFlag).toBe(true)
      const cmd = new Command([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = async (path: string): Promise<unknown> => (path === 'loopress/v1/api-namespace' ? {namespace: 'loopress-api/v1'} : [])
      Object.assign(cmd, {localConfig: {rootDir: dir}, siteConfig: makeEnv('staging'), wpClient: {get}})
      // eslint-disable-next-line no-await-in-loop -- one command at a time, they share process.exitCode
      resources.push(Object.keys((await cmd.run()).resources))
    }

    expect(resources).toEqual([['route', 'api-namespace'], ['hook']])
  })
})

describe('excludedFileFor', () => {
  it('excludes nothing for an id its resource has no file for', () => {
    activateExclusions({config: {environments: {staging: {exclude: ['menus']}}, rootDir: dir}, cwd: dir, envName: 'staging', honors: true})

    expect(excludedFileFor(join(dir, 'menus'), 'location/primary', {fileName() {/* no file */}})).toBe(false)
  })
})

describe('sharedReads', () => {
  it('shares plain reads only: one with options, or any other request, goes to the site', async () => {
    const wp = {get: vi.fn(async () => 'read'), post: vi.fn(async () => 'posted')}
    const shared = sharedReads(wp as unknown as WpClient)
    const options = {timeout: 1} as unknown as Parameters<WpClient['get']>[1]

    await shared.get('a', options)
    await shared.get('a', options)

    expect(wp.get.mock.calls).toEqual([['a', options], ['a', options]])
    expect(await shared.post('a', {})).toBe('posted')
  })
})

describe('what a diff command says of itself and refuses', () => {
  it('documents the topic and the folder of its resource', () => {
    const Command = resourceDiffCommand('theme-style', {command: 'theme style', description: 'Compare the styles', pathNoun: 'styles directory'})

    expect(Command.args.path?.description).toBe('Path to styles directory (overrides project config)')
    expect(Command.description).toBe('Compare the styles')
    expect(Command.enableJsonFlag).toBe(true)
    expect(Command.examples).toEqual(['$ lps theme style diff', '$ lps theme style diff --env staging', '$ lps theme style diff --env staging --against production'])
    expect(Command.flags.against?.description).toBe('Compare the primary environment against this second environment instead of against local files')
    expect(resourceDiffCommand('hook', {description: 'Compare the hooks', pathNoun: 'hooks directory'}).examples[0]).toBe('$ lps hook diff')
  })

  it('refuses a path together with --against', () => {
    const {cmd, sides} = make()
    const provider: ResourceStateProvider = {dirKind: 'hook', local: async () => state({}), remote: async () => state({}), resource: 'hook', title: 'Hooks'}

    expect(() => cmd.providerTarget(provider, sides(site({})), 'hooks')).toThrow('A [PATH] argument cannot be combined with --against: --against compares two environments, not local files.')
  })

  it('compares with an environment that has credentials, and asks for them otherwise', () => {
    const {cmd} = make()
    const wpFor = (environment: string): unknown => (cmd as unknown as {wpForEnvironment(name: string): unknown}).wpForEnvironment(environment)
    const getEnvironment = vi.spyOn(configManager, 'getEnvironment')

    getEnvironment.mockReturnValue(makeEnv('production', 'https://acme.com'))
    expect(wpFor('production')).toBeInstanceOf(WpClient)
    getEnvironment.mockReturnValue({...makeEnv('production', 'https://acme.com'), appPassword: ''})
    expect(() => wpFor('production')).toThrow('No credentials configured for "production". Run `lps project config` to add them.')
  })
})
