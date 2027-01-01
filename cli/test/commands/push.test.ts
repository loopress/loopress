import {confirm} from '@inquirer/prompts'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import pMap from 'p-map'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../src/adapters/files/loopress-config.js'
import {writeLastSeen} from '../../src/adapters/state/last-seen.js'
import Push from '../../src/commands/push.js'
import {PruneRefusedError} from '../../src/core/php-files-command.js'
import {collectInSyncStep} from '../../src/core/push-command.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {answerThemes, makeCapabilities, makeLightCapabilities, stubCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('../../src/utils/ci.js', () => ({isCi: () => Boolean(process.env.CI), isKnownCiProvider: () => true}))
vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
}))

// Tests run without a TTY; keep that default and flip to true only in the tests that cover
// the interactive confirmation path (same convention as test/core/push-command.test.ts).
const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({
  isInteractive: () => interactive.value,
}))

const ALL_COMMAND_IDS = [
  'plugin:push',
  'composer:push',
  'cpt:push',
  'taxonomy:push',
  'meta:push',
  'role:push',
  'acf:push',
  'route:push',
  'hook:push',
  'block:push',
  'form:push',
  'pattern:push',
  'theme:child:push',
  'theme:style:push',
  'app:push',
  'page:push',
  'menu:push',
  'option:push',
  'snippet:push',
]

// The default fixture manages plugins through loopress.json and has no composer.json, so
// composer:push is skipped as unconfigured.
const DELEGATED_IDS = ALL_COMMAND_IDS.filter((id) => id !== 'composer:push')

// Directories of the resources every site can hold: a project without one skips its step.
const CORE_DIRS = ['cpt', 'taxonomies', 'meta', 'roles', 'menus', 'options', 'routes', 'hooks', 'blocks', 'patterns', 'pages', 'apps']

// What `wp/v2/themes` answers: by default a block theme, matching the Global Styles file every
// test project tracks.
const ACTIVE_BLOCK_THEME = [{status: 'active', stylesheet: 'bakery', theme_supports: {'block-templates': true}}]
const themes = vi.hoisted(() => ({value: [] as unknown[]}))

class TestPush extends Push {
  setup(options: {
    dryRun?: boolean | undefined
    localConfig?: LoopressLocalConfig | undefined
    overwrite?: boolean | undefined
    siteConfig: EnvironmentConfig
    yes?: boolean | undefined
  }) {
    this.dryRun = options.dryRun ?? false
    this.overwrite = options.overwrite ?? false
    this.yes = options.yes ?? false
    this.siteConfig = options.siteConfig
    this.localConfig = options.localConfig ?? {plugins: {akismet: '5.3.3'}}
  }
}

function make(
  options: {
    argv?: string[]
    capabilities?: ReturnType<typeof makeCapabilities>
    dryRun?: boolean
    localConfig?: LoopressLocalConfig
    overwrite?: boolean
    siteConfig?: EnvironmentConfig
    yes?: boolean
  } = {},
) {
  const cmd = new TestPush(options.argv ?? [], fakeOclifConfig)
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: vi.fn(async (path: string) => answerThemes(path, themes.value))}
  stubCapabilities(cmd, options.capabilities ?? makeCapabilities())
  cmd.setup({
    dryRun: options.dryRun,
    localConfig: options.localConfig,
    overwrite: options.overwrite,
    siteConfig: options.siteConfig ?? makeEnv('staging', 'https://staging.acme.com'),
    yes: options.yes,
  })
  const logs = silenceLogs(cmd)
  return {cmd, logs}
}

describe('push', () => {
  let projectDir: string

  beforeEach(() => {
    resetFakeOclifConfig()
    vi.clearAllMocks()
    interactive.value = false
    // An empty project: the cli/ package's own composer.json must not count as the project's.
    projectDir = mkdtempSync(join(tmpdir(), 'lps-push-test-'))
    // Plugin-backed pushes and Global Styles are skipped when the project doesn't use them, see
    // the dedicated tests below.
    for (const dir of [...CORE_DIRS, 'acf', 'forms', 'snippets', 'theme', 'theme/templates']) {
      mkdirSync(join(projectDir, dir))
      // A directory counts as used only when it holds something.
      writeFileSync(join(projectDir, dir, 'placeholder.txt'), '')
    }

    writeFileSync(join(projectDir, 'theme', 'bakery-global-styles.json'), '{}')
    themes.value = ACTIVE_BLOCK_THEME
    vi.spyOn(process, 'cwd').mockReturnValue(projectDir)
  })

  afterEach(() => {
    vi.mocked(process.cwd).mockRestore()
    rmSync(projectDir, {force: true, recursive: true})
  })

  it('pushes composer on its own, next to plugins, when composer.json holds libraries', async () => {
    writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3.0'}}))
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make()

    await cmd.run()

    const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
    expect(ran).toEqual(ALL_COMMAND_IDS)
  })

  it('refuses a plugin declared in composer.json before pushing anything, with the block to paste', async () => {
    writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({require: {'wpackagist-plugin/akismet': '5.3.3'}}))
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow('"akismet": {"version": "5.3.3", "active": true}')
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
  })

  it('--only pushes just those resources, in push order, and reports the rest skipped', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({argv: ['--only', 'page,acf']})

    const {results} = await cmd.run()

    const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
    expect(ran).toEqual(['acf:push', 'page:push'])
    expect(results.find((r) => r.label === 'snippets')?.status).toBe('skipped')
    expect(results.find((r) => r.label === 'pages')?.status).toBe('pushed')
  })

  it('--only snippet pushes even when composer.json is invalid', async () => {
    writeFileSync(join(projectDir, 'composer.json'), '{not json')
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({argv: ['--only', 'snippet']})

    await cmd.run()

    const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
    expect(ran).toEqual(['snippet:push'])
  })

  it('--skip leaves a target out of the site checks so it cannot block the run', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({argv: ['--skip', 'plugin,template,api,hook,block,app,page,pattern', '--skip', 'snippet'], capabilities: makeLightCapabilities()})

    const {results} = await cmd.run()

    expect(results.find((r) => r.label === 'plugins')?.status).toBe('skipped')
    expect(results.find((r) => r.label === 'snippets')?.status).toBe('skipped')
  })

  it('says a narrowed run pushed only the selected resources', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({argv: ['--only', 'page']})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\nSelected resources pushed, the others are skipped.')
    expect(logs.log).not.toHaveBeenCalledWith('\nAll resources pushed.')
  })

  it('says nothing was pushed when every step found the site in sync', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async () => {
      collectInSyncStep()
      return {}
    })
    const {cmd, logs} = make({argv: ['--only', 'page,option']})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\nNothing to push, everything is in sync.')
  })

  it('does not say in sync when one step wrote something', async () => {
    let calls = 0
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async () => {
      if (calls++ === 0) collectInSyncStep()
      return {}
    })
    const {cmd, logs} = make({argv: ['--only', 'page,option']})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\nSelected resources pushed, the others are skipped.')
  })

  it('says a dry run has nothing to push when every step found its items unchanged', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({changes: [{id: 'a', status: 'unchanged'}], status: 'dry-run'})
    const {cmd, logs} = make({argv: ['--only', 'page,option'], dryRun: true})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('✓ pages: nothing to push')
    expect(logs.log).toHaveBeenCalledWith('\nNothing to push, every selected resource is in sync, the others are skipped.')
  })

  it('says a step would push when its unchanged dry run would prune a file', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id) => ({
      changes: [{id: 'a', status: 'unchanged'}],
      ...(id === 'hook:push' && {pruned: ['obsolete']}),
      status: 'dry-run',
    }))
    const {cmd, logs} = make({argv: ['--only', 'hook,page'], dryRun: true})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('✓ hooks would push')
    expect(logs.log).toHaveBeenCalledWith('\nWould push: hooks. The other selected resources are in sync, the rest are skipped.')
  })

  it('says an unchanged child theme would push when the push would activate it', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id) => ({
      ...(id === 'theme:child:push' && {activates: 'bakery-loopress'}),
      changes: {css: [], parts: [], templates: [{id: 'single', status: 'unchanged'}]},
      status: 'dry-run',
    }))
    const {cmd, logs} = make({argv: ['--only', 'template,page'], dryRun: true})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('✓ templates and parts would push')
    expect(logs.log).toHaveBeenCalledWith('\nWould push: templates and parts. The other selected resources are in sync, the rest are skipped.')
  })

  it('rejects an unknown --only resource', async () => {
    const {cmd} = make({argv: ['--only', 'nope']})

    await expect(cmd.run()).rejects.toThrow('Unknown resource "nope" in --only')
  })

  it('delegates to every resource push, in dependency order, with the resolved env and --production-confirmed', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({siteConfig: makeEnv('staging', 'https://staging.acme.com')})

    await cmd.run()

    expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(DELEGATED_IDS.length)
    for (const [index, commandId] of DELEGATED_IDS.entries()) {
      expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(index + 1, commandId, ['--env', 'staging', '--production-confirmed'])
    }
  })

  it('forwards --dry-run to every delegated push', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({dryRun: true})

    await cmd.run()

    expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('plugin:push', ['--env', 'staging', '--production-confirmed', '--dry-run'])
  })

  // --yes must never stand in for --overwrite.
  it('forwards --overwrite only when given', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    await make().cmd.run()
    expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('plugin:push', ['--env', 'staging', '--production-confirmed'])

    await make({overwrite: true, yes: true}).cmd.run()
    expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('plugin:push', ['--env', 'staging', '--production-confirmed', '--yes', '--overwrite'])
  })

  // Confirming the target is not confirming what a step uninstalls or prunes.
  it('forwards --yes only when given', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    await make().cmd.run()
    expect(vi.mocked(fakeOclifConfig.runCommand).mock.calls.some(([, argv]) => argv?.includes('--yes'))).toBe(false)

    await make({yes: true}).cmd.run()
    expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('plugin:push', ['--env', 'staging', '--production-confirmed', '--yes'])
  })

  it('reports success once every resource pushed', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make()

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\nAll resources pushed.')
  })

  it('returns a per-resource result for --json, so push_all in the MCP server has something to parse', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make()

    const result = await cmd.run()

    expect(result.results).toHaveLength(ALL_COMMAND_IDS.length)
    expect(result.results.filter((entry) => entry.status !== 'pushed')).toEqual([{label: 'composer', status: 'skipped'}])
  })

  // Unconfigured is the common case, not a failure: it must not stop the run before anything
  // else is pushed.
  it('skips plugins and composer when the project manages neither', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({localConfig: {}})

    await cmd.run()

    const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
    expect(ran).toEqual(ALL_COMMAND_IDS.filter((id) => id !== 'plugin:push' && id !== 'composer:push'))
    expect(logs.log).toHaveBeenCalledWith('\n→ plugins: not configured, skipped')
    expect(logs.log).toHaveBeenCalledWith('\n→ composer: not configured, skipped')
    expect(logs.log).toHaveBeenCalledWith('\nAll resources pushed.')
  })

  it.each([
    ['cpt', 'cpt:push', 'post types'],
    ['taxonomies', 'taxonomy:push', 'taxonomies'],
    ['meta', 'meta:push', 'post meta'],
    ['roles', 'role:push', 'roles'],
    ['menus', 'menu:push', 'menus'],
    ['options', 'option:push', 'options'],
    ['routes', 'route:push', 'REST routes'],
    ['hooks', 'hook:push', 'hooks'],
    ['blocks', 'block:push', 'dynamic blocks'],
    ['patterns', 'pattern:push', 'patterns'],
    ['pages', 'page:push', 'pages'],
  ])('skips %s when the project has no directory for it', async (dir, commandId, label) => {
    rmSync(join(projectDir, dir), {recursive: true})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make()

    await cmd.run()

    const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
    expect(ran).not.toContain(commandId)
    expect(logs.log).toHaveBeenCalledWith(`\n→ ${label}: not configured, skipped`)
  })

  it('skips snippets when the project has no snippets directory, instead of failing on ENOENT', async () => {
    rmSync(join(projectDir, 'snippets'), {recursive: true})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make()

    await cmd.run()

    const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
    expect(ran).not.toContain('snippet:push')
    expect(logs.log).toHaveBeenCalledWith('\n→ snippets: not configured, skipped')
  })

  it('skips apps when the project has no apps directory, and leaves them out with --skip app', async () => {
    rmSync(join(projectDir, 'apps'), {recursive: true})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const first = make()
    await first.cmd.run()
    expect(vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)).not.toContain('app:push')
    expect(first.logs.log).toHaveBeenCalledWith('\n→ apps: not configured, skipped')

    vi.mocked(fakeOclifConfig.runCommand).mockClear()
    mkdirSync(join(projectDir, 'apps'))
    writeFileSync(join(projectDir, 'apps', 'placeholder.txt'), '')
    const second = make({argv: ['--skip', 'app']})
    await second.cmd.run()
    expect(vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)).not.toContain('app:push')
    expect(second.logs.log).toHaveBeenCalledWith('\n→ apps: not selected, skipped')
  })

  it('tells a failed app build how to go on', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id) => {
      if (id === 'app:push') throw new Error('search: `npm run build` failed (exit code 1):\nsh: vite: not found')
      return {}
    })
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow(/apps failed to push: search: `npm run build` failed[\s\S]*--skip app/u)
  })

  it('keeps the build failure in the error app:push throws after its task list', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id) => {
      if (id === 'app:push') throw new Error('1 app failed to push.\nsearch: `npm run build` failed (exit code 1):\nsh: vite: not found')
      return {}
    })
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow(/--skip app/u)
  })

  it('still runs the snippet step when the last push or pull to this site saw snippets and the directory is gone', async () => {
    rmSync(join(projectDir, 'snippets'), {recursive: true})
    await writeLastSeen(projectDir, 'snippet', 'staging', {keys: ['7']})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make()

    await cmd.run()

    const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
    expect(ran).toContain('snippet:push')
  })

  it('still runs the step of a resource whose last file was deleted', async () => {
    rmSync(join(projectDir, 'cpt'), {recursive: true})
    await writeLastSeen(projectDir, 'cpt', 'staging', {keys: ['film']})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make()

    await cmd.run()

    expect(vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)).toContain('cpt:push')
  })

  it('says there is nothing to push in a folder with no resource', async () => {
    rmSync(projectDir, {force: true, recursive: true})
    mkdirSync(projectDir)
    const {cmd, logs} = make({localConfig: {}})

    await cmd.run()

    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    expect(logs.log).toHaveBeenCalledWith('\nNothing to push here.')
    expect(logs.log).not.toHaveBeenCalledWith('\nAll resources pushed.')
  })

  it('skips the snippet step when the last push to this site held no snippet', async () => {
    rmSync(join(projectDir, 'snippets'), {recursive: true})
    await writeLastSeen(projectDir, 'snippet', 'staging', {keys: []})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make()

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\n→ snippets: not configured, skipped')
  })

  // A dry run reads the site, so a missing form plugin used to fail it with a 409 (and warn on a
  // real push) for a project that has no forms at all. Same for ACF.
  it.each([
    ['forms', 'form:push', 'forms'],
    ['acf', 'acf:push', 'ACF'],
  ])('skips %s when the project has no directory for it, dry run included', async (dir, commandId, label) => {
    rmSync(join(projectDir, dir), {recursive: true})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})

    await pMap([false, true], async (dryRun) => {
      vi.mocked(fakeOclifConfig.runCommand).mockClear()
      const {cmd, logs} = make({dryRun})

      await cmd.run()

      const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
      expect(ran).not.toContain(commandId)
      expect(logs.log).toHaveBeenCalledWith(`\n→ ${label}: not configured, skipped`)
    }, {concurrency: 1})
  })

  describe('a resource the project uses on a site that cannot hold it', () => {
    it('refuses before pushing anything, saying which plugin to declare', async () => {
      const {cmd} = make({capabilities: makeCapabilities({integrations: {snippets: false}})})

      await expect(cmd.run()).rejects.toThrow(
        /Nothing was pushed[\s\S]*snippets: no supported snippet plugin is active on staging\. Add code-snippets \(or insert-headers-and-footers\) to the project: `lps plugin add code-snippets`/u,
      )
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    })

    it('lets it through when loopress.json pins the plugin active: the plugins step installs it first', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make({
        capabilities: makeCapabilities({integrations: {acf: false}}),
        localConfig: {plugins: {'advanced-custom-fields': '6.8.10'}},
      })

      await cmd.run()

      const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
      expect(ran).toContain('plugin:push')
      expect(ran.indexOf('plugin:push')).toBeLessThan(ran.indexOf('acf:push'))
    })

    it('skips the step on dry-run: nothing activates the plugin, so the site has nothing to preview against', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make({
        capabilities: makeCapabilities({integrations: {acf: false}}),
        dryRun: true,
        localConfig: {plugins: {'advanced-custom-fields': '6.8.10'}},
      })

      const result = await cmd.run()

      const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
      expect(ran).toContain('plugin:push')
      expect(ran).not.toContain('acf:push')
      expect(result.results).toContainEqual({label: 'ACF', status: 'skipped'})
      expect(logs.log).toHaveBeenCalledWith('\n→ ACF: ACF is not active until this push activates it, skipped')
    })

    it('still refuses when loopress.json pins the plugin inactive', async () => {
      const {cmd} = make({
        capabilities: makeCapabilities({integrations: {acf: false}}),
        localConfig: {plugins: {'advanced-custom-fields': {active: false, version: '6.8.10'}}},
      })

      await expect(cmd.run()).rejects.toThrow(/ACF: ACF is not active on staging\. The project declares advanced-custom-fields: remove its "active": false/u)
    })

    it('names every blocked resource at once, dry run included', async () => {
      const {cmd} = make({capabilities: makeCapabilities({integrations: {acf: false, form: false}}), dryRun: true})

      await expect(cmd.run()).rejects.toThrow(/ACF: ACF is not active[\s\S]*forms: no supported form plugin is active/u)
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    })

    it('points a Loopress Light site at Full for snippets', async () => {
      const {cmd} = make({capabilities: makeLightCapabilities()})

      await expect(cmd.run()).rejects.toThrow(/snippets: snippets need Loopress Full on staging\. Install Loopress Full\./u)
    })

    it('refuses on Light a Full-only feature or plugins the project uses, dry run included', async () => {
      const {cmd} = make({capabilities: makeLightCapabilities(), dryRun: true})

      await expect(cmd.run()).rejects.toThrow(/plugins: plugins and Composer need Loopress Full[\s\S]*hooks: hooks need Loopress Full/u)
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    })

    it('with --skip-unsupported, skips what the site cannot hold instead of refusing, and warns with the fix', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {acf: false, form: false}})})

      const result = await cmd.run()

      const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
      expect(ran).not.toContain('acf:push')
      expect(ran).not.toContain('form:push')
      expect(ran).toContain('page:push')
      expect(result.results).toContainEqual({label: 'ACF', reason: 'ACF is not active on staging', status: 'skipped'})
      expect(logs.log).toHaveBeenCalledWith('\n→ ACF: ACF is not active, skipped (--skip-unsupported)')
      expect(logs.warn).toHaveBeenCalledWith(expect.stringMatching(/ACF: ACF is not active on staging\.[\s\S]*forms: no supported form plugin is active on staging\./u))
    })

    it('with --skip-unsupported, skips a Full feature on Light and exits cleanly', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeLightCapabilities()})

      await expect(cmd.run()).resolves.toBeDefined()

      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith('hook:push', expect.anything())
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('hooks: hooks need Loopress Full on staging. Install Loopress Full.'))
    })

    it('with --skip-unsupported on Light, skips a missing ACF the project declares and names what Light can do', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make({
        argv: ['--skip-unsupported'],
        capabilities: makeLightCapabilities({integrations: {acf: false}}),
        localConfig: {plugins: {'advanced-custom-fields': '6.8.10'}},
      })

      const result = await cmd.run()

      const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
      // Light has no plugin push, so nothing earlier in the run activates ACF.
      expect(ran).not.toContain('acf:push')
      expect(ran).toContain('option:push')
      expect(result.results).toContainEqual({label: 'ACF', reason: 'ACF is not active on staging', status: 'skipped'})
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('ACF: ACF is not active on staging. Install and activate advanced-custom-fields (or secure-custom-fields) in wp-admin'))
    })

    it.each([
      {expected: '\nNothing to push, every checked resource is in sync, the others are skipped.', wouldWrite: undefined},
      {expected: '\nWould push: pages. The other checked resources are in sync, the rest are skipped.', wouldWrite: 'page:push'},
    ])('with --skip-unsupported, a dry run only calls the checked resources in sync ($wouldWrite)', async ({expected, wouldWrite}) => {
      vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id) => ({changes: [{id: 'a', status: id === wouldWrite ? 'update' : 'unchanged'}], status: 'dry-run'}))
      const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {acf: false}}), dryRun: true})

      await cmd.run()

      expect(logs.log).toHaveBeenCalledWith(expected)
    })

    it('does not warn with --skip-unsupported when the site holds everything', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make({argv: ['--skip-unsupported']})

      await cmd.run()

      expect(logs.warn).not.toHaveBeenCalled()
    })

    it('skips on Light what needs Full when the project does not use it', async () => {
      for (const dir of ['snippets', 'theme/templates', 'routes', 'hooks', 'blocks', 'patterns', 'pages', 'apps']) rmSync(join(projectDir, dir), {recursive: true})
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make({capabilities: makeLightCapabilities(), localConfig: {}})

      await cmd.run()

      const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
      expect(ran).toEqual(['cpt:push', 'taxonomy:push', 'meta:push', 'role:push', 'acf:push', 'form:push', 'theme:style:push', 'menu:push', 'option:push'])
      expect(logs.log).toHaveBeenCalledWith('\n→ hooks: hooks need Loopress Full, skipped')
      expect(logs.log).toHaveBeenCalledWith('\n→ REST routes: REST routes need Loopress Full, skipped')
      expect(logs.log).toHaveBeenCalledWith('\n→ snippets: snippets need Loopress Full, skipped')
      expect(logs.log).toHaveBeenCalledWith('\n→ apps: apps need Loopress Full, skipped')
    })
  })

  describe('templates and parts', () => {
    it('skips them when the project has no template, part or CSS directory', async () => {
      rmSync(join(projectDir, 'theme/templates'), {recursive: true})
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make({dryRun: true})

      await cmd.run()

      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith('theme:child:push', expect.anything())
      expect(logs.log).toHaveBeenCalledWith('\n→ templates and parts: not configured, skipped')
    })

    it('skips them even when loopress.json asks for the child theme, which would be empty', async () => {
      rmSync(join(projectDir, 'theme/templates'), {recursive: true})
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      await make({localConfig: {activateChildTheme: true, plugins: {akismet: '5.3.3'}}}).cmd.run()

      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith('theme:child:push', expect.anything())
    })
  })

  describe('Global Styles', () => {
    function ranStyles(): boolean {
      return vi.mocked(fakeOclifConfig.runCommand).mock.calls.some(([id]) => id === 'theme:style:push')
    }

    it('pushes them right after templates and parts when the active block theme has its file', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      await make().cmd.run()

      const ran = vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)
      expect(ran.indexOf('theme:style:push')).toBe(ran.indexOf('theme:child:push') + 1)
    })

    it('skips them without asking the site when the project tracks none', async () => {
      rmSync(join(projectDir, 'theme', 'bakery-global-styles.json'))
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make()

      await cmd.run()

      expect(ranStyles()).toBe(false)
      expect(logs.log).toHaveBeenCalledWith('\n→ Global Styles: not configured, skipped')
    })

    it('skips them on a classic theme instead of failing the run', async () => {
      themes.value = [{status: 'active', stylesheet: 'storefront', theme_supports: {}}]
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make()

      await cmd.run()

      expect(ranStyles()).toBe(false)
      expect(logs.log).toHaveBeenCalledWith('\n→ Global Styles: the active theme "storefront" is a classic theme, skipped')
      expect(logs.log).toHaveBeenCalledWith('\nAll resources pushed.')
    })

    it('skips them when the only file is for another theme than the active one', async () => {
      themes.value = [{status: 'active', stylesheet: 'twentytwentyfive', theme_supports: {'block-templates': true}}]
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make()

      await cmd.run()

      expect(ranStyles()).toBe(false)
      expect(logs.log).toHaveBeenCalledWith('\n→ Global Styles: no file for the active theme "twentytwentyfive", skipped')
    })

    it('lets the step run and report it when the theme list cannot be read', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make()
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: vi.fn().mockRejectedValue(new Error('down'))}

      await cmd.run()

      expect(ranStyles()).toBe(true)
    })
  })

  it('stops at the first failed resource and names the ones not attempted', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('boom'))
    const {cmd, logs} = make()

    await expect(cmd.run()).rejects.toThrow('post types failed to push: boom. Already pushed, and still on the site: plugins. Not attempted: taxonomies, post meta,')

    expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(2)
    expect(logs.log).toHaveBeenCalledWith('✗ post types failed: boom')
  })

  it('does not double the final period of a step message', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('Nope.'))
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow(/^plugins failed to push: Nope\.( Not attempted|$)/u)
  })

  it('runs the steps after a refused prune, then fails the run naming it', async () => {
    const calls = vi.mocked(fakeOclifConfig.runCommand)
    calls.mockResolvedValueOnce({}).mockRejectedValueOnce(new PruneRefusedError('Refusing to prune: x.')).mockResolvedValue({})
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow(/refused:\n {2}post types: Refusing to prune: x\./u)
    expect(calls.mock.calls.length).toBeGreaterThan(2)
  })

  it('names nothing as skipped when the last resource fails', async () => {
    const calls = vi.mocked(fakeOclifConfig.runCommand)
    for (let i = 0; i < DELEGATED_IDS.length - 1; i++) calls.mockResolvedValueOnce({})
    calls.mockRejectedValueOnce(new Error('bang'))
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow(/^snippets failed to push: bang\. Already pushed, and still on the site: [^.]*, options\.$/u)
  })

  it('announces each resource, confirms what pushed and says what it skipped', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make()

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\n→ Pushing post types...')
    expect(logs.log).toHaveBeenCalledWith('✓ post types pushed')
    expect(logs.log).toHaveBeenCalledWith('\n→ composer: not configured, skipped')
    expect(logs.warn).not.toHaveBeenCalled()
  })

  it('says a dry run would push instead of claiming it pushed', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({dryRun: true})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('✓ post types would push')
    expect(logs.log).not.toHaveBeenCalledWith('✓ post types pushed')
  })

  it('does not list the resources it skipped among those not attempted', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('boom'))
    const {cmd} = make({argv: ['--skip', 'taxonomy']})

    await expect(cmd.run()).rejects.toThrow(/^post types failed to push: boom\. Already pushed, and still on the site: plugins\. Not attempted: post meta, /u)
  })

  it('warns with the held back resources before stopping on a failure under --skip-unsupported', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('boom'))
    const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {snippets: false}})})

    await expect(cmd.run()).rejects.toThrow('plugins failed to push: boom.')

    expect(logs.warn).toHaveBeenCalledWith(expect.stringMatching(/^Skipped with --skip-unsupported, this site can't hold them:\n {2}snippets: /u))
  })

  it('words the closing line for a dry run, narrowed or not', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const full = make({dryRun: true})
    const narrowed = make({argv: ['--only', 'page'], dryRun: true})

    await full.cmd.run()
    await narrowed.cmd.run()

    expect(full.logs.log).toHaveBeenCalledWith('\nEvery resource would push.')
    expect(narrowed.logs.log).toHaveBeenCalledWith('\nEvery selected resource would push, the others are skipped.')
  })

  it('tells why each resource was skipped: not selected, or not used by the project', async () => {
    rmSync(join(projectDir, 'options'), {recursive: true})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({argv: ['--skip', 'taxonomy']})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\n→ taxonomies: not selected, skipped')
    expect(logs.log).toHaveBeenCalledWith('\n→ options: not configured, skipped')
  })

  it('skips a Full-only resource the project does not use on Light, with the reason', async () => {
    for (const dir of ['acf', 'routes', 'blocks', 'forms', 'hooks', 'pages', 'apps', 'patterns', 'snippets', 'theme']) rmSync(join(projectDir, dir), {recursive: true})
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({capabilities: makeLightCapabilities(), localConfig: {}})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith(expect.stringMatching(/^\n→ hooks: hooks need Loopress Full.*, skipped$/u))
  })

  it('names composer.json when it is not valid JSON', async () => {
    writeFileSync(join(projectDir, 'composer.json'), '{not json')
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow(/composer\.json/u)
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
  })

  it('puts each blocked resource on its own indented line', async () => {
    const {cmd} = make({capabilities: makeLightCapabilities()})

    await expect(cmd.run()).rejects.toThrow(/^Nothing was pushed, the project uses what this site can't hold:\n {2}plugins: .*\n {2}\S.*: .*Install Loopress Full/u)
  })

  it('puts each resource held back by --skip-unsupported on its own indented line', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {acf: false, form: false}})})

    await cmd.run()

    expect(String(logs.warn.mock.calls[0]?.[0])).toMatch(/can't hold them:\n {2}\S.*\n {2}\S.*\nResources that depend on them/u)
  })

  describe('production guard', () => {
    it('asks once before pushing anything, in a TTY', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make({siteConfig: makeEnv('production', 'https://acme.com')})

      await cmd.run()

      expect(confirm).toHaveBeenCalledTimes(1)
      expect(confirm).toHaveBeenCalledWith({default: true, message: 'Push to production (https://acme.com)?'})
      expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('plugin:push', ['--env', 'production', '--production-confirmed'])
    })

    it('aborts without delegating when declined', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(false)
      const {cmd} = make({siteConfig: makeEnv('production', 'https://acme.com')})

      await expect(cmd.run()).rejects.toThrow('Aborted.')

      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    })

    it('refuses outside a TTY without --yes', async () => {
      const {cmd} = make({siteConfig: makeEnv('production', 'https://acme.com')})

      await expect(cmd.run()).rejects.toThrow(/production.*--yes/u)
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    })

    it('skips the prompt with --yes', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make({siteConfig: makeEnv('production', 'https://acme.com'), yes: true})

      await cmd.run()

      expect(confirm).not.toHaveBeenCalled()
    })

    it('skips the prompt on dry-run', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make({dryRun: true, siteConfig: makeEnv('production', 'https://acme.com')})

      await cmd.run()

      expect(confirm).not.toHaveBeenCalled()
    })
  })

  describe('mutation gaps', () => {
    it('rejects an unknown --skip resource, naming the flag', async () => {
      const {cmd} = make({argv: ['--skip', 'nope']})

      await expect(cmd.run()).rejects.toThrow('Unknown resource "nope" in --skip.')
    })

    it('refuses a plugin in composer.json when only composer is selected', async () => {
      writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({require: {'wpackagist-plugin/akismet': '5.3.3'}}))
      const {cmd} = make({argv: ['--only', 'composer']})

      await expect(cmd.run()).rejects.toThrow('"akismet": {"version": "5.3.3", "active": true}')
    })

    it('says "some steps were" refused when several prunes were refused', async () => {
      vi.mocked(fakeOclifConfig.runCommand)
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new PruneRefusedError('Refusing to prune: x.'))
        .mockRejectedValueOnce(new PruneRefusedError('Refusing to prune: y.'))
        .mockResolvedValue({})
      const {cmd} = make()

      await expect(cmd.run()).rejects.toThrow(/^The rest was pushed, but some steps were refused:\n {2}post types: Refusing to prune: x\.\n {2}taxonomies: Refusing to prune: y\.$/u)
    })

    it('says "a step was" refused for a single refused prune', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValueOnce({}).mockRejectedValueOnce(new PruneRefusedError('Refusing to prune: x.')).mockResolvedValue({})
      const {cmd} = make()

      await expect(cmd.run()).rejects.toThrow(/^The rest was pushed, but a step was refused:\n {2}post types: Refusing to prune: x\.$/u)
    })

    it('still warns about the unsupported steps it skipped when a prune was refused', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValueOnce({}).mockRejectedValueOnce(new PruneRefusedError('Refusing to prune: x.')).mockResolvedValue({})
      const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {snippets: false}})})

      await expect(cmd.run()).rejects.toThrow(/a step was refused/u)
      expect(logs.warn).toHaveBeenCalledWith(expect.stringMatching(/snippets: no supported snippet plugin is active on staging/u))
    })

    it('lets a plugin-backed step through when any one of its plugins is pinned active', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make({capabilities: makeCapabilities({integrations: {snippets: false}}), localConfig: {plugins: {'code-snippets': '3.6.8'}}})

      await cmd.run()

      expect(vi.mocked(fakeOclifConfig.runCommand).mock.calls.map(([id]) => id)).toContain('snippet:push')
    })

    it('refuses templates and parts on a site without the pages module', async () => {
      const {cmd} = make({capabilities: makeCapabilities({resources: makeCapabilities().resources.filter((resource) => resource !== 'pages')})})

      await expect(cmd.run()).rejects.toThrow(/templates and parts: /u)
    })

    it('skips plugins and composer on Light when the project declares no plugin and has no composer.json', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      for (const dir of ['acf', 'forms', 'snippets', 'hooks', 'blocks', 'routes', 'patterns', 'pages', 'apps', 'theme']) rmSync(join(projectDir, dir), {force: true, recursive: true})
      const {cmd, logs} = make({capabilities: makeLightCapabilities(), localConfig: {}})

      const {results} = await cmd.run()

      expect(results.find((r) => r.label === 'composer')).toEqual({label: 'composer', status: 'skipped'})
      expect(logs.log).toHaveBeenCalledWith('\n→ composer: plugins and Composer need Loopress Full, skipped')
    })

    it('refuses a plugin in composer.json when only plugins are selected', async () => {
      writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({require: {'wpackagist-plugin/akismet': '5.3.3'}}))
      const {cmd} = make({argv: ['--only', 'plugin']})

      await expect(cmd.run()).rejects.toThrow('"akismet": {"version": "5.3.3", "active": true}')
    })

    it('says a resource the project does not use is not configured', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      rmSync(join(projectDir, 'snippets'), {force: true, recursive: true})
      const {cmd, logs} = make()

      await cmd.run()

      expect(logs.log).toHaveBeenCalledWith('\n→ snippets: not configured, skipped')
    })

    it('reports Global Styles skipped on a classic theme', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      themes.value = [{status: 'active', stylesheet: 'storefront', theme_supports: {}}]
      const {cmd} = make()

      const {results} = await cmd.run()

      expect(results.find((r) => r.label === 'Global Styles')?.status).toBe('skipped')
    })
  })

})
