import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import Pull from '../../src/commands/pull.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {answerThemes, makeCapabilities, makeLightCapabilities, stubCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('../../src/adapters/files/loopress-config.js', () => ({
  readLocalConfig: vi.fn().mockResolvedValue({}),
  serializeLocalConfig: (config: unknown) => new TextEncoder().encode(`${JSON.stringify(config, null, 2)}\n`),
}))

const ALL_COMMAND_IDS = [
  'composer:pull',
  'plugin:pull',
  'cpt:pull',
  'taxonomy:pull',
  'meta:pull',
  'role:pull',
  'acf:pull',
  'route:pull',
  'hook:pull',
  'block:pull',
  'form:pull',
  'pattern:pull',
  'menu:pull',
  'option:pull',
  'snippet:pull',
]

// The commands that delete orphaned local files and so accept --yes.
const SUPPORTS_YES = new Set(['acf:pull', 'block:pull', 'cpt:pull', 'form:pull', 'hook:pull', 'menu:pull', 'meta:pull', 'option:pull', 'pattern:pull', 'role:pull', 'route:pull', 'snippet:pull', 'taxonomy:pull'])

class TestPull extends Pull {
  setup(options: {dryRun?: boolean | undefined; siteConfig: EnvironmentConfig; yes?: boolean | undefined}) {
    this.dryRun = options.dryRun ?? false
    this.yes = options.yes ?? false
    this.siteConfig = options.siteConfig
    this.localConfig = {}
  }
}

type PullFiles = (dir: string, pull: {files: Array<{content: Uint8Array; path: string}>}) => Promise<{changes: unknown[]}>

// The first pass (every target planning before any writes) is left out unless `firstPass`: the
// targets are stubs here, see test/core/pull-plan-family.test.ts for the real one. loopress.json
// is planned and written through pullFiles, stubbed: `pullFiles` gets its calls.
function make(options: {argv?: string[]; capabilities?: ReturnType<typeof makeCapabilities>; dryRun?: boolean; firstPass?: boolean; siteConfig?: EnvironmentConfig; yes?: boolean} = {}) {
  const cmd = new TestPull(options.argv ?? [], fakeOclifConfig)
  stubCapabilities(cmd, options.capabilities ?? makeCapabilities())
  if (options.firstPass !== true) vi.spyOn(cmd as unknown as {refuseBeforeWriting: () => Promise<void>}, 'refuseBeforeWriting').mockResolvedValue()
  const pullFiles = vi.spyOn(cmd as unknown as {pullFiles: PullFiles}, 'pullFiles').mockResolvedValue({changes: [{}]})
  cmd.setup({
    dryRun: options.dryRun,
    siteConfig: options.siteConfig ?? makeEnv('staging', 'https://staging.acme.com'),
    yes: options.yes,
  })
  const logs = silenceLogs(cmd)
  return {cmd, logs, pullFiles}
}

// The loopress.json contents written through pullFiles.
function writtenConfigs(pullFiles: {mock: {calls: Array<Parameters<PullFiles>>}}): unknown[] {
  return pullFiles.mock.calls.map(([, {files}]) => JSON.parse(new TextDecoder().decode(files[0]?.content)) as unknown)
}

describe('pull', () => {
  beforeEach(() => {
    resetFakeOclifConfig()
    vi.clearAllMocks()
  })

  it('delegates to every resource pull, composer before plugins, with the resolved env', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({siteConfig: makeEnv('staging', 'https://staging.acme.com')})

    await cmd.run()

    expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(ALL_COMMAND_IDS.length)
    for (const [index, commandId] of ALL_COMMAND_IDS.entries()) {
      expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(index + 1, commandId, ['--env', 'staging'])
    }
  })

  it('forwards --dry-run to every delegated pull', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({dryRun: true})

    await cmd.run()

    for (const commandId of ALL_COMMAND_IDS) {
      expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith(commandId, ['--env', 'staging', '--dry-run'])
    }
  })

  it('forwards --yes only to the pulls that delete orphaned files', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({yes: true})

    await cmd.run()

    for (const commandId of ALL_COMMAND_IDS) {
      const expected = SUPPORTS_YES.has(commandId) ? ['--env', 'staging', '--yes'] : ['--env', 'staging']
      expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith(commandId, expected)
    }
  })

  it('does not forward --yes when the user did not pass it', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make()

    await cmd.run()

    for (const commandId of ALL_COMMAND_IDS) {
      expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith(commandId, ['--env', 'staging'])
    }
  })

  it('reports success once every resource pulled', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make()

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\nAll resources pulled.')
  })

  it('returns a per-resource result for --json, so pull_all in the MCP server has something to parse', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make()

    const result = await cmd.run()

    expect(result.results).toHaveLength(ALL_COMMAND_IDS.length + 1)
    // This project tracks no Global Styles.
    expect(result.results.filter((entry) => entry.status !== 'pulled')).toEqual([{label: 'Global Styles', status: 'skipped'}])
  })

  describe('Global Styles', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
      mkdirSync(join(dir, 'theme'))
      writeFileSync(join(dir, 'theme', '.keep'), '')
      writeFileSync(join(dir, 'theme', 'bakery-global-styles.json'), '{}')
      vi.spyOn(process, 'cwd').mockReturnValue(dir)
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    })

    afterEach(() => {
      vi.mocked(process.cwd).mockRestore()
      rmSync(dir, {force: true, recursive: true})
    })

    function withActiveTheme(theme: Record<string, unknown>) {
      const made = make()
      ;(made.cmd as unknown as {wpClient: unknown}).wpClient = {get: vi.fn(async (path: string) => answerThemes(path, [{status: 'active', ...theme}]))}
      return made
    }

    it('pulls them once the project tracks them, on a block theme', async () => {
      await withActiveTheme({stylesheet: 'twentytwentyfive', theme_supports: {'block-templates': true}}).cmd.run()

      expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('theme:style:pull', ['--env', 'staging'])
    })

    it('skips them on a classic theme instead of failing the run', async () => {
      const {cmd, logs} = withActiveTheme({stylesheet: 'storefront', theme_supports: {}})

      const result = await cmd.run()

      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith('theme:style:pull', expect.anything())
      expect(logs.log).toHaveBeenCalledWith('\n→ Global Styles: the active theme "storefront" is a classic theme, skipped')
      expect(result.results).toContainEqual({label: 'Global Styles', status: 'skipped'})
    })

    it('lets the step run and report it when the theme list cannot be read', async () => {
      const {cmd} = make()
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {get: vi.fn().mockRejectedValue(new Error('down'))}

      await cmd.run()

      expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('theme:style:pull', ['--env', 'staging'])
    })
  })

  it('continues past a failed resource and still pulls the rest', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('boom')).mockResolvedValue({})
    const {cmd, logs} = make()

    await expect(cmd.run()).rejects.toThrow('1 resource failed to pull.')

    expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(ALL_COMMAND_IDS.length)
    expect(logs.log).toHaveBeenCalledWith('✗ composer failed: boom')
    expect(logs.log).toHaveBeenCalledWith('✓ plugins pulled')
  })

  it('announces each resource before pulling it and never warns on a clean run', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make()

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('\n→ Pulling composer...')
    expect(logs.log).toHaveBeenCalledWith('\n→ Pulling options...')
    expect(logs.warn).not.toHaveBeenCalled()
  })

  it('records the failure reason of a resource in the --json result and in the thrown message', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('boom')).mockResolvedValue({})
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow('1 resource failed to pull. composer: boom')
  })

  it('logs the reason when a resource the project uses cannot be pulled from the site', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
    mkdirSync(join(dir, 'snippets'))
    writeFileSync(join(dir, 'snippets', '.keep'), '')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({capabilities: makeCapabilities({integrations: {snippets: false}})})

    await expect(cmd.run()).rejects.toThrow()

    expect(logs.log).toHaveBeenCalledWith('\n✗ snippets failed: no supported snippet plugin is active on staging. Pass --skip-unsupported to leave it out.')
    vi.mocked(process.cwd).mockRestore()
    rmSync(dir, {force: true, recursive: true})
  })

  it('warns exactly once with the skipped resources and what to declare', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
    mkdirSync(join(dir, 'snippets'))
    writeFileSync(join(dir, 'snippets', '.keep'), '')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {snippets: false}})})

    await cmd.run()

    expect(logs.warn).toHaveBeenCalledTimes(1)
    expect(String(logs.warn.mock.calls[0]?.[0])).toMatch(/^Skipped with --skip-unsupported, this site can't hold them:\n {2}snippets: no supported snippet plugin is active on staging\./u)
    vi.mocked(process.cwd).mockRestore()
    rmSync(dir, {force: true, recursive: true})
  })

  it('skips, without asking the site, a resource whose plugin it lacks when the project does not use it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({capabilities: makeCapabilities({integrations: {acf: false}})})

    const result = await cmd.run()

    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith('acf:pull', expect.anything())
    expect(result.results).toContainEqual({label: 'ACF', status: 'skipped'})
    expect(logs.log).toHaveBeenCalledWith('\n→ ACF: not configured, skipped')
    vi.mocked(process.cwd).mockRestore()
    rmSync(dir, {force: true, recursive: true})
  })

  it('fails, without asking the site, a resource whose plugin it lacks when the project uses it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
    mkdirSync(join(dir, 'snippets'))
    writeFileSync(join(dir, 'snippets', '.keep'), '')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({capabilities: makeCapabilities({integrations: {snippets: false}})})

    await expect(cmd.run()).rejects.toThrow('1 resource failed to pull. snippets: no supported snippet plugin is active on staging')
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith('snippet:pull', expect.anything())
    vi.mocked(process.cwd).mockRestore()
    rmSync(dir, {force: true, recursive: true})
  })

  it('with --skip-unsupported, skips a resource the project uses and the site cannot hold, then warns with the fix', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
    mkdirSync(join(dir, 'snippets'))
    writeFileSync(join(dir, 'snippets', '.keep'), '')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {snippets: false}})})

    const result = await cmd.run()

    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith('snippet:pull', expect.anything())
    expect(result.results).toContainEqual({label: 'snippets', reason: 'no supported snippet plugin is active on staging', status: 'skipped'})
    expect(logs.log).toHaveBeenCalledWith('\n→ snippets: no supported snippet plugin is active, skipped (--skip-unsupported)')
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('snippets: no supported snippet plugin is active on staging. Add code-snippets'))
    vi.mocked(process.cwd).mockRestore()
    rmSync(dir, {force: true, recursive: true})
  })

  it('joins every failure reason in the thrown message', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('one')).mockRejectedValueOnce(new Error('two')).mockResolvedValue({})
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow('2 resources failed to pull. composer: one; plugins: two')
  })

  it('lists each skipped resource on its own line in the --skip-unsupported warning', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
    mkdirSync(join(dir, 'snippets'))
    writeFileSync(join(dir, 'snippets', '.keep'), '')
    mkdirSync(join(dir, 'forms'))
    writeFileSync(join(dir, 'forms', '.keep'), '')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {form: false, snippets: false}})})

    await cmd.run()

    expect(String(logs.warn.mock.calls[0]?.[0])).toMatch(/\n {2}forms: .*\n {2}snippets: /u)
    vi.mocked(process.cwd).mockRestore()
    rmSync(dir, {force: true, recursive: true})
  })

  it('skips the Full-only resources and Composer on Light when the project does not use them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
    writeFileSync(join(dir, 'composer.json'), '{}')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make({capabilities: makeLightCapabilities()})

    await cmd.run()

    for (const commandId of ['composer:pull', 'route:pull', 'hook:pull', 'pattern:pull', 'snippet:pull']) {
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith(commandId, expect.anything())
    }

    expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('menu:pull', ['--env', 'staging'])
    expect(logs.log).toHaveBeenCalledWith('\n→ composer: Composer files need Loopress Full, skipped')
    expect(logs.log).toHaveBeenCalledWith('\n→ REST routes: REST routes need Loopress Full, skipped')
    vi.mocked(process.cwd).mockRestore()
    rmSync(dir, {force: true, recursive: true})
  })

  it('fails a Full-only resource on Light when the project uses it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
    mkdirSync(join(dir, 'hooks'))
    writeFileSync(join(dir, 'hooks', '.keep'), '')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make({capabilities: makeLightCapabilities()})

    await expect(cmd.run()).rejects.toThrow('1 resource failed to pull. hooks: hooks need Loopress Full on staging')
    vi.mocked(process.cwd).mockRestore()
    rmSync(dir, {force: true, recursive: true})
  })

  it('reports the plural count when multiple resources fail', async () => {
    vi.mocked(fakeOclifConfig.runCommand)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('bang'))
      .mockResolvedValue({})
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow('2 resources failed to pull.')
  })

  describe('runtime', () => {
    const runtime = {php: '8.1.27', wordpress: '6.6.2'}

    it('writes the WordPress and PHP minors of a production environment, through the pull plan', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, pullFiles} = make({capabilities: makeCapabilities({runtime}), siteConfig: makeEnv('production', 'https://acme.com')})
      await cmd.run()

      expect(pullFiles).toHaveBeenCalledWith(process.cwd(), expect.objectContaining({only: ['loopress.json']}))
      expect(writtenConfigs(pullFiles)).toEqual([{runtime: {php: '8.1', wordpress: '6.6'}}])
    })

    it('leaves it alone for a staging environment', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, pullFiles} = make({capabilities: makeCapabilities({runtime}), siteConfig: makeEnv('staging', 'https://staging.acme.com')})
      await cmd.run()

      expect(pullFiles).not.toHaveBeenCalled()
    })

    it('leaves it alone when the plugin is too old to send it, with one line', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs, pullFiles} = make({capabilities: makeCapabilities(), siteConfig: makeEnv('production', 'https://acme.com')})
      await cmd.run()

      expect(pullFiles).not.toHaveBeenCalled()
      expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('does not report its WordPress and PHP versions'))
    })

    it('does not write on a dry run', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs, pullFiles} = make({capabilities: makeCapabilities({runtime}), dryRun: true, siteConfig: makeEnv('production', 'https://acme.com')})
      await cmd.run()

      expect(pullFiles).not.toHaveBeenCalled()
      expect(logs.log).toHaveBeenCalledWith('\n→ [dry-run] Would write runtime (WordPress 6.6, PHP 8.1) to loopress.json')
    })

    it('says what it wrote, and keeps it for the rest of the run', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs} = make({capabilities: makeCapabilities({runtime}), siteConfig: makeEnv('production', 'https://acme.com')})
      await cmd.run()

      expect(logs.log).toHaveBeenCalledWith('\n→ Wrote runtime (WordPress 6.6, PHP 8.1) to loopress.json')
      expect((cmd as unknown as {localConfig: unknown}).localConfig).toEqual({runtime: {php: '8.1', wordpress: '6.6'}})
    })

    // The plugins pull rewrites loopress.json, which this run just changed: that change is its own.
    it('lets the plugins pull over the loopress.json it wrote, and only that pull', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make({capabilities: makeCapabilities({runtime}), siteConfig: makeEnv('production', 'https://acme.com')})
      await cmd.run()

      const overwritten = vi.mocked(fakeOclifConfig.runCommand).mock.calls.filter(([, argv]) => argv?.includes('--overwrite')).map(([id]) => id)
      expect(overwritten).toEqual(['plugin:pull'])
    })

    it.each([
      ['already matches', {php: '8.1', wordpress: '6.6'}, false],
      ['has another PHP', {php: '8.0', wordpress: '6.6'}, true],
      ['has another WordPress', {php: '8.1', wordpress: '6.5'}, true],
    ])('writes only when loopress.json %s', async (_label, current, writes) => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd, logs, pullFiles} = make({capabilities: makeCapabilities({runtime}), siteConfig: makeEnv('production', 'https://acme.com')})
      ;(cmd as unknown as {localConfig: unknown}).localConfig = {runtime: current}
      await cmd.run()

      expect(pullFiles.mock.calls.length > 0).toBe(writes)
      expect(logs.log.mock.calls.some((call) => String(call[0]).includes('runtime ('))).toBe(writes)
    })
  })

  describe('first pass', () => {
    it('runs every target once with no write before running them for real, with no --overwrite', async () => {
      const order: string[] = []
      vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id) => {
        order.push(id)
        return {}
      })
      const {cmd} = make({firstPass: true})

      await cmd.run()

      expect(order).toEqual([...ALL_COMMAND_IDS, ...ALL_COMMAND_IDS])
      for (const [, argv] of vi.mocked(fakeOclifConfig.runCommand).mock.calls) expect(argv).not.toContain('--overwrite')
    })

    it('leaves to the second pass a target failing for another reason than a refusal', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('site down')).mockResolvedValue({})
      const {cmd} = make({firstPass: true})

      await expect(cmd.run()).resolves.toEqual(expect.objectContaining({results: expect.arrayContaining([{label: 'composer', status: 'pulled'}])}))
      expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(ALL_COMMAND_IDS.length * 2)
    })

    it.each([
      ['a dry run', {dryRun: true}],
      ['--overwrite', {argv: ['--overwrite']}],
    ])('is skipped on %s, which refuses nothing', async (_label, options) => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make({...options, firstPass: true})
      ;(cmd as unknown as {overwrite: boolean}).overwrite = 'argv' in options

      await cmd.run()

      expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(ALL_COMMAND_IDS.length)
    })
  })

  it('does not suggest --skip-unsupported when only a pull itself failed', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('boom')).mockResolvedValue({})
    const {cmd} = make()

    await expect(cmd.run()).rejects.toThrow(/^1 resource failed to pull\. composer: boom$/u)
  })

  describe('a resource the project uses on a site that cannot hold it', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-pull-test-'))
      mkdirSync(join(dir, 'snippets'))
      writeFileSync(join(dir, 'snippets', '.keep'), '')
      vi.spyOn(process, 'cwd').mockReturnValue(dir)
    })

    afterEach(() => {
      vi.mocked(process.cwd).mockRestore()
      rmSync(dir, {force: true, recursive: true})
    })

    it('suggests --skip-unsupported in the thrown message', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make({capabilities: makeCapabilities({integrations: {snippets: false}})})

      await expect(cmd.run()).rejects.toThrow(
        /^1 resource failed to pull\. snippets: no supported snippet plugin is active on staging\. Pass --skip-unsupported to leave the unsupported ones out\.$/u,
      )
    })

    it('still warns about the skipped ones when another pull fails', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('boom')).mockResolvedValue({})
      const {cmd, logs} = make({argv: ['--skip-unsupported'], capabilities: makeCapabilities({integrations: {snippets: false}})})

      await expect(cmd.run()).rejects.toThrow(/^1 resource failed to pull\. composer: boom$/u)
      expect(logs.warn).toHaveBeenCalledTimes(1)
      expect(logs.warn).toHaveBeenCalledWith(expect.stringMatching(/^Skipped with --skip-unsupported/u))
    })
  })
})
