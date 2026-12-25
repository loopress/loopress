import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import type PullCommand from '../../src/commands/pull.js'

import {type SiteCapabilities} from '../../src/adapters/wordpress/capabilities.js'
import {makeCapabilities, makeLightCapabilities, stubCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

const TARGETS = [
  ['composer:pull', 'composer'],
  ['plugin:pull', 'plugins'],
  ['cpt:pull', 'post types'],
  ['taxonomy:pull', 'taxonomies'],
  ['meta:pull', 'post meta'],
  ['role:pull', 'roles'],
  ['acf:pull', 'ACF'],
  ['route:pull', 'REST routes'],
  ['hook:pull', 'hooks'],
  ['block:pull', 'dynamic blocks'],
  ['form:pull', 'forms'],
  ['pattern:pull', 'patterns'],
  ['theme:style:pull', 'Global Styles'],
  ['menu:pull', 'menus'],
  ['option:pull', 'options'],
  ['snippet:pull', 'snippets'],
] as const

// What only Loopress Full holds, or needs a plugin Light sites may lack.
const NEEDS_FULL = ['composer:pull', 'route:pull', 'hook:pull', 'block:pull', 'pattern:pull', 'snippet:pull']
const NO_YES = new Set(['composer:pull', 'plugin:pull', 'theme:style:pull'])
const runtime = {php: '8.1.27', wordpress: '6.6.2'}

type PlanCheck = {planCheck?: {refusals: string[]}}

describe('pull, target by target', () => {
  let dir: string
  let ran: Array<[string, string[]]>
  let step: (id: string, planning: boolean) => Promise<void>
  let base: PlanCheck

  beforeEach(() => {
    resetFakeOclifConfig()
    dir = mkdtempSync(join(tmpdir(), 'lps-pull-passes-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    // The project tracks Global Styles, on a block theme.
    mkdirSync(join(dir, 'theme'))
    writeFileSync(join(dir, 'theme/bakery-global-styles.json'), '{}')
    ran = []
    step = async () => {/* pulls fine */}
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id, argv) => {
      ran.push([id, argv ?? []])
      await step(id, base.planCheck !== undefined)
    })
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  // Loaded inside each test, like a run of the CLI: the list of targets is read then.
  async function make({capabilities = makeCapabilities(), changes = [{}], ...internals}: Record<string, unknown> & {capabilities?: SiteCapabilities; changes?: unknown[]} = {}) {
    vi.resetModules()
    const {LoopressCommand} = await import('../../src/core/base.js')
    base = LoopressCommand as unknown as PlanCheck
    const {default: Pull} = (await import('../../src/commands/pull.js'))
    const cmd = new Pull([], fakeOclifConfig)
    stubCapabilities(cmd, capabilities)
    const pullFiles = vi.fn(async () => ({changes}))
    const get = async () => [{status: 'active', stylesheet: 'bakery', theme_supports: {'block-templates': true}}]
    Object.assign(cmd, {localConfig: {}, pullFiles, siteConfig: makeEnv('staging', 'https://acme.com'), wpClient: {get}, ...internals})
    const {log} = silenceLogs(cmd)
    return {cmd, lines: () => log.mock.calls.map(([line]) => line), pullFiles, Pull}
  }

  const production = {siteConfig: makeEnv('production', 'https://acme.com')}
  const argvOf = (id: string): string[][] => ran.filter(([ranId]) => ranId === id).map(([, argv]) => argv)

  it('prints JSON with --json, a result per target in order', async () => {
    const {cmd, Pull} = await make({overwrite: true})

    expect(Pull.enableJsonFlag).toBe(true)
    expect(await cmd.run()).toEqual({results: TARGETS.map(([, label]) => ({label, status: 'pulled'}))})
  })

  it('hands --yes to the targets that can delete local files', async () => {
    const {cmd} = await make({overwrite: true, yes: true})

    await cmd.run()

    expect(ran).toEqual(TARGETS.map(([id]) => [id, ['--env', 'staging', ...(NO_YES.has(id) ? [] : ['--yes']), '--overwrite']]))
  })

  it('runs one target at a time, in both passes', async () => {
    let active = 0
    let most = 0
    step = async () => {
      active += 1
      most = Math.max(most, active)
      await new Promise((resolve) => {
        setTimeout(resolve, 1)
      })
      active -= 1
    }

    const {cmd} = await make()

    await cmd.run()

    expect(ran.map(([id]) => id)).toEqual([...TARGETS, ...TARGETS].map(([id]) => id))
    expect(most).toBe(1)
  })

  it('asks a site for nothing it cannot give, in either pass', async () => {
    const {cmd} = await make({capabilities: makeLightCapabilities({integrations: {acf: false, form: false}})})

    await cmd.run()

    const expected = TARGETS.map(([id]) => id).filter((id) => ![...NEEDS_FULL, 'acf:pull', 'form:pull'].includes(id))
    expect(ran.map(([id]) => id)).toEqual([...expected, ...expected])
  })

  it.each([
    ['route', 'routes'],
    ['hook', 'hooks'],
    ['block', 'blocks'],
    ['pattern', 'patterns'],
    ['snippet', 'snippets'],
    ['acf', 'acf'],
    ['form', 'forms'],
  ])('fails on %s when the project has files for it and the site cannot hold it', async (id, folder) => {
    mkdirSync(join(dir, folder))
    writeFileSync(join(dir, folder, 'a.json'), '{}')
    const {cmd} = await make({capabilities: makeLightCapabilities({integrations: {acf: false, form: false}}), overwrite: true})
    const label = TARGETS.find(([target]) => target === `${id}:pull`)?.[1]

    await expect(cmd.run()).rejects.toThrow(`1 resource failed to pull. ${label}: `)
  })

  describe('a refusal in the first pass', () => {
    const refuse = (message: string): never => {
      base.planCheck?.refusals.push(message)
      throw new Error(message)
    }

    it('stops the run before any write, naming each target once', async () => {
      step = async (id, planning) => {
        if (planning && (id === 'cpt:pull' || id === 'menu:pull')) refuse(`${id} has local work`)
      }

      const {cmd} = await make()

      await expect(cmd.run()).rejects.toThrow(/^post types: cpt:pull has local work\nmenus: menu:pull has local work$/u)
      expect(ran).toHaveLength(TARGETS.length)
    })

    it('can come from loopress.json itself, planned for the runtime', async () => {
      const pullFiles = async () => refuse('loopress.json has local work')
      const {cmd} = await make({...production, capabilities: makeCapabilities({runtime}), pullFiles})

      await expect(cmd.run()).rejects.toThrow(/^runtime: loopress\.json has local work$/u)
    })
  })

  describe('the runtime of production', () => {
    const wrote = '\n→ Wrote runtime (WordPress 6.6, PHP 8.1) to loopress.json'

    it('is planned in the first pass, and written in the second one only', async () => {
      const {cmd, lines, pullFiles} = await make({...production, capabilities: makeCapabilities({runtime})})

      await cmd.run()

      const content = new TextEncoder().encode(`${JSON.stringify({runtime: {php: '8.1', wordpress: '6.6'}}, null, 2)}\n`)
      const call = [dir, {files: [{content: expect.anything(), path: 'loopress.json'}], only: ['loopress.json']}]
      expect(pullFiles.mock.calls).toEqual([call, call])
      const [, plan] = pullFiles.mock.calls[0] as unknown as [string, {files: Array<{content: Uint8Array}>}]
      expect(new TextDecoder().decode(plan.files[0]?.content)).toBe(new TextDecoder().decode(content))
      expect(lines().filter((line) => line === wrote)).toHaveLength(1)
      expect(argvOf('plugin:pull')).toEqual([['--env', 'production'], ['--env', 'production', '--overwrite']])
    })

    it.each([
      ['a staging site', {capabilities: makeCapabilities({runtime})}],
      ['a plugin that does not send it', production],
      ['a runtime already there', {...production, capabilities: makeCapabilities({runtime}), localConfig: {runtime: {php: '8.1', wordpress: '6.6'}}}],
      ['a loopress.json with nothing to change', {...production, capabilities: makeCapabilities({runtime}), changes: []}],
    ])('leaves the plugins pull to its own rules with %s', async (_name, options) => {
      const {cmd} = await make(options)

      await cmd.run()

      for (const argv of argvOf('plugin:pull')) expect(argv).not.toContain('--overwrite')
    })

    it('changes nothing on a dry run', async () => {
      const {cmd, pullFiles} = await make({...production, capabilities: makeCapabilities({runtime}), dryRun: true})

      await cmd.run()

      expect(pullFiles).not.toHaveBeenCalled()
      expect(argvOf('plugin:pull')).toEqual([['--env', 'production', '--dry-run']])
    })
  })
})
