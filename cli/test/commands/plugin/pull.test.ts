import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import type {LoopressProjectConfiguration} from '../../../src/types/project-config.generated.js'

import Pull from '../../../src/commands/plugin/pull.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {type WpNativePlugin} from '../../../src/types/plugin.js'
import {type LoopressLocalConfig} from '../../../src/utils/loopress-config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

const prompts = vi.hoisted(() => ({checkbox: vi.fn(), interactive: false}))
vi.mock('@inquirer/prompts', () => ({checkbox: prompts.checkbox}))
vi.mock('../../../src/lib/interactive.js', () => ({isInteractive: () => prompts.interactive}))

type PullInternals = {
  dryRun: boolean
  localConfig: LoopressLocalConfig
  siteConfig: EnvironmentConfig
  wpClient: {get: ReturnType<typeof vi.fn>}
}

function nativePlugin(overrides: Partial<WpNativePlugin> & {plugin: string}): WpNativePlugin {
  return {name: overrides.plugin, plugin_uri: '', status: 'active', version: '1.0.0', ...overrides}
}

describe('plugin pull', () => {
  let dir: string

  function make(dryRun: boolean, localConfig: LoopressLocalConfig = {}, argv: string[] = []) {
    const cmd = new Pull(argv, fakeOclifConfig)
    const internals = cmd as unknown as PullInternals
    internals.dryRun = dryRun
    internals.localConfig = localConfig
    internals.siteConfig = makeEnv('production', 'https://acme.com')
    const logs = silenceLogs(cmd)
    const get = vi.fn()
    internals.wpClient = {get}
    return {cmd, get, internals, logs}
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-plugin-pull-test-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    prompts.interactive = false
    prompts.checkbox.mockReset()
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('pins the selected plugins to the version running on the site', async () => {
    const {cmd, get, logs} = make(false, {}, ['--plugin', 'akismet'])
    get.mockResolvedValue([nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'})])

    await cmd.run()

    expect(get).toHaveBeenCalledWith('wp/v2/plugins')
    const written: LoopressProjectConfiguration = JSON.parse(await readFile(join(dir, 'loopress.json'), 'utf8'))
    expect(written.plugins).toEqual({akismet: '5.3.3'})
    expect(logs.log).toHaveBeenCalledWith('Wrote 1 plugins to loopress.json')
  })

  it('writes no empty "plugins" entry for a site with nothing to track', async () => {
    const {cmd, get} = make(false)
    get.mockResolvedValue([])

    await cmd.run()

    expect(existsSync(join(dir, 'loopress.json'))).toBe(false)
  })

  it('records inactive plugins as such, so a later push does not switch them on', async () => {
    const {cmd, get, logs} = make(false, {plugins: {'hello-dolly': '1.7.2'}}, ['--plugin', 'akismet'])
    get.mockResolvedValue([
      nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'}),
      nativePlugin({plugin: 'hello-dolly/hello-dolly.php', status: 'inactive', version: '1.7.2'}),
    ])

    await cmd.run()

    const written: LoopressProjectConfiguration = JSON.parse(await readFile(join(dir, 'loopress.json'), 'utf8'))
    expect(written.plugins).toEqual({akismet: '5.3.3', 'hello-dolly': {active: false, version: '1.7.2'}})
    expect(logs.log).toHaveBeenCalledWith('  ~ Updated: hello-dolly 1.7.2 → 1.7.2 (inactive)')
  })

  it('never manages itself under any of its historical slugs', async () => {
    const {cmd, get} = make(false, {}, ['--plugin', 'akismet', '--plugin', 'loopress', '--plugin', 'loopress-full'])
    get.mockResolvedValue([
      nativePlugin({plugin: 'loopress/loopress.php'}),
      nativePlugin({plugin: 'loopress-full/loopress-full.php'}),
      nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'}),
    ])

    await cmd.run()

    const written: LoopressProjectConfiguration = JSON.parse(await readFile(join(dir, 'loopress.json'), 'utf8'))
    expect(written.plugins).toEqual({akismet: '5.3.3'})
  })

  it('writes loopress.json and leaves composer.json alone when a composer.json exists', async () => {
    const composerJson = JSON.stringify({name: 'acme/site', require: {'monolog/monolog': '^3.0'}})
    writeFileSync(join(dir, 'composer.json'), composerJson)
    const {cmd, get} = make(false, {plugins: {akismet: '5.3.0'}}, ['--plugin', 'woocommerce'])
    get.mockResolvedValue([
      nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'}),
      nativePlugin({plugin: 'woocommerce/woocommerce.php', status: 'inactive', version: '9.5.0'}),
    ])

    const result = await cmd.run()

    const written: LoopressProjectConfiguration = JSON.parse(await readFile(join(dir, 'loopress.json'), 'utf8'))
    expect(written.plugins).toEqual({akismet: '5.3.3', woocommerce: {active: false, version: '9.5.0'}})
    expect(result.added).toEqual(['woocommerce'])
    expect(await readFile(join(dir, 'composer.json'), 'utf8')).toBe(composerJson)
  })

  it('merges with the existing manifest, preserving plugins no longer reported by the site', async () => {
    const {cmd, get} = make(false, {plugins: {'gravity-forms': '2.8.0'}}, ['--plugin', 'akismet'])
    get.mockResolvedValue([nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'})])

    await cmd.run()

    const written: LoopressProjectConfiguration = JSON.parse(await readFile(join(dir, 'loopress.json'), 'utf8'))
    expect(written.plugins).toEqual({akismet: '5.3.3', 'gravity-forms': '2.8.0'})
  })

  it('reports a version change under "~ Updated" on a real run', async () => {
    const {cmd, get, logs} = make(false, {plugins: {woocommerce: '9.4.2'}})
    get.mockResolvedValue([nativePlugin({plugin: 'woocommerce/woocommerce.php', version: '9.5.0'})])

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('  ~ Updated: woocommerce 9.4.2 → 9.5.0')
    const written: LoopressProjectConfiguration = JSON.parse(await readFile(join(dir, 'loopress.json'), 'utf8'))
    expect(written.plugins).toEqual({woocommerce: '9.5.0'})
  })

  it('returns the added/merged/updated/status result shape on a real run', async () => {
    const {cmd, get} = make(false, {plugins: {woocommerce: '9.4.2'}}, ['--plugin', 'akismet'])
    get.mockResolvedValue([
      nativePlugin({plugin: 'woocommerce/woocommerce.php', version: '9.4.2'}),
      nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'}),
    ])

    const result = await cmd.run()

    expect(result).toEqual({
      added: ['akismet'],
      merged: {akismet: '5.3.3', woocommerce: '9.4.2'},
      status: 'success',
      untracked: [],
      updated: [],
    })
  })

  it('writes nothing to loopress.json on a dry run', async () => {
    const {cmd, get, logs} = make(true, {}, ['--plugin', 'akismet'])
    get.mockResolvedValue([nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'})])

    await cmd.run()

    expect(existsSync(join(dir, 'loopress.json'))).toBe(false)
    expect(logs.log).toHaveBeenCalledWith('[dry-run] Would write 1 plugins to loopress.json')
  })

  it('logs the pull, the untracked plugins, then what it wrote, added and updated', async () => {
    const {cmd, get, logs} = make(false, {plugins: {woocommerce: '9.4.2'}}, ['--plugin', 'akismet'])
    get.mockResolvedValue([
      nativePlugin({plugin: 'woocommerce/woocommerce.php', version: '9.5.0'}),
      nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'}),
      nativePlugin({plugin: 'hello/hello.php', version: '1.7.2'}),
    ])

    await cmd.run()

    expect(logs.log.mock.calls.filter(([line]) => !String(line).startsWith('Not in a Git repository'))).toEqual([
      ['Pulling plugins from https://acme.com'],
      ['  - Not tracked: hello (add one with `lps plugin pull --plugin <slug>`)'],
      ['Wrote 2 plugins to loopress.json'],
      ['  + Added: akismet'],
      ['  ~ Updated: woocommerce 9.4.2 → 9.5.0'],
    ])
    expect(logs.warn).not.toHaveBeenCalled()
  })

  it('logs what a dry run would write, added and updated', async () => {
    const {cmd, get, logs} = make(true, {plugins: {woocommerce: '9.4.2'}}, ['--plugin', 'akismet'])
    get.mockResolvedValue([
      nativePlugin({plugin: 'woocommerce/woocommerce.php', version: '9.5.0'}),
      nativePlugin({plugin: 'akismet/akismet.php', version: '5.3.3'}),
    ])

    await cmd.run()

    expect(logs.log.mock.calls.filter(([line]) => !String(line).startsWith('Not in a Git repository'))).toEqual([
      ['Pulling plugins from https://acme.com'],
      ['[dry-run] Would write 2 plugins to loopress.json'],
      ['  + akismet'],
      ['  ~ woocommerce (9.4.2 → 9.5.0)'],
    ])
  })

  it.each([false, true])('lists every added plugin, comma separated, and warns about nothing (dry run: %s)', async (dryRun) => {
    const {cmd, get, logs} = make(dryRun, {})
    get.mockResolvedValue([nativePlugin({plugin: 'akismet/akismet.php'}), nativePlugin({plugin: 'hello/hello.php'})])
    vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(false)
    prompts.interactive = true
    prompts.checkbox.mockResolvedValue(['akismet', 'hello'])

    const result = await cmd.run()

    expect(logs.log).toHaveBeenCalledWith(dryRun ? '  + akismet, hello' : '  + Added: akismet, hello')
    expect(logs.warn).not.toHaveBeenCalled()
    expect(result).toEqual({
      added: ['akismet', 'hello'],
      merged: {akismet: '1.0.0', hello: '1.0.0'},
      status: dryRun ? 'dry-run' : 'success',
      untracked: [],
      updated: [],
    })
  })

  it.each([false, true])('logs no added line when nothing was added (dry run: %s)', async (dryRun) => {
    const {cmd, get, logs} = make(dryRun, {plugins: {woocommerce: '9.4.2'}})
    get.mockResolvedValue([nativePlugin({plugin: 'woocommerce/woocommerce.php', version: '9.4.2'})])

    await cmd.run()

    expect(logs.log).not.toHaveBeenCalledWith(expect.stringMatching(/^ {2}\+/u))
  })

  describe('choosing which plugins to track', () => {
    const site = [
      nativePlugin({plugin: 'woocommerce/woocommerce.php', version: '9.5.0'}),
      nativePlugin({plugin: 'wordfence/wordfence.php', version: '8.0.0'}),
      nativePlugin({plugin: 'akismet/akismet.php', status: 'inactive', version: '5.3.3'}),
    ]

    it('without a terminal, refreshes tracked plugins only and lists the others as untracked', async () => {
      const {cmd, get, logs} = make(false, {plugins: {woocommerce: '9.4.0'}})
      get.mockResolvedValue(site)

      const result = await cmd.run()

      expect(prompts.checkbox).not.toHaveBeenCalled()
      expect(result.untracked).toEqual(['wordfence', 'akismet'])
      const written: LoopressProjectConfiguration = JSON.parse(await readFile(join(dir, 'loopress.json'), 'utf8'))
      expect(written.plugins).toEqual({woocommerce: '9.5.0'})
      expect(logs.log).toHaveBeenCalledWith('  - Not tracked: wordfence, akismet (add one with `lps plugin pull --plugin <slug>`)')
    })

    it('offers only the untracked plugins, unticked, and tracks the ones picked', async () => {
      prompts.interactive = true
      prompts.checkbox.mockResolvedValue(['akismet'])
      const {cmd, get} = make(false, {plugins: {woocommerce: '9.5.0'}})
      get.mockResolvedValue(site)

      const result = await cmd.run()

      expect(prompts.checkbox).toHaveBeenCalledWith({
        choices: [
          {name: 'wordfence 8.0.0', value: 'wordfence'},
          {name: 'akismet 5.3.3 (inactive)', value: 'akismet'},
        ],
        message: 'Which of these plugins should the project track? Leave the ones that only belong on this environment unticked.',
      })
      const {choices} = prompts.checkbox.mock.calls[0]?.[0] as {choices: Array<{checked?: boolean; value: string}>}
      expect(choices.map((choice) => choice.value)).toEqual(['wordfence', 'akismet'])
      expect(choices.some((choice) => choice.checked)).toBe(false)
      expect(result.untracked).toEqual(['wordfence'])
      const written: LoopressProjectConfiguration = JSON.parse(await readFile(join(dir, 'loopress.json'), 'utf8'))
      expect(written.plugins).toEqual({akismet: {active: false, version: '5.3.3'}, woocommerce: '9.5.0'})
    })

    it('does not ask when every installed plugin is already tracked', async () => {
      prompts.interactive = true
      const {cmd, get} = make(false, {plugins: {woocommerce: '9.5.0'}})
      get.mockResolvedValue([site[0]])

      await cmd.run()

      expect(prompts.checkbox).not.toHaveBeenCalled()
    })

    it('does not ask under --json, even in a terminal', async () => {
      prompts.interactive = true
      const {cmd, get} = make(false, {plugins: {woocommerce: '9.5.0'}})
      vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)
      get.mockResolvedValue(site)

      await cmd.run()

      expect(prompts.checkbox).not.toHaveBeenCalled()
    })

    it('does not ask with --yes, even in a terminal', async () => {
      prompts.interactive = true
      const {cmd, get} = make(false, {plugins: {woocommerce: '9.5.0'}}, ['--yes'])
      get.mockResolvedValue(site)

      await cmd.run()

      expect(prompts.checkbox).not.toHaveBeenCalled()
    })

    it('warns about a --plugin that is not installed on this environment', async () => {
      const {cmd, get, logs} = make(false, {}, ['--plugin', 'ghost'])
      get.mockResolvedValue(site)

      await cmd.run()

      expect(logs.warn).toHaveBeenCalledWith('--plugin ghost: not installed on this environment, skipped.')
    })
  })
})
