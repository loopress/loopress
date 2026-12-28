import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import {confirmUninstall} from '../../../src/adapters/prompts/interactive.js'
import {readSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import Push from '../../../src/commands/plugin/push.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {lockManaging} from '../../helpers/composer-lock.js'
import {notFoundError} from '../../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

const {requestPluginInfo} = vi.hoisted(() => ({requestPluginInfo: vi.fn()}))
vi.mock('../../../src/resources/dependencies/wporg.js', () => ({requestPluginInfo}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({confirmUninstall: vi.fn(async () => true)}))

const SYNC_OK = {composerJson: '{}', composerLock: null, message: 'ok', output: 'Nothing to install', removed: []}

class TestPush extends Push {
  protected override async guardProductionPush(): Promise<void> {}
  protected override async recordDeployment(): Promise<void> {}

  setup(config: LoopressLocalConfig, siteConfig: EnvironmentConfig) {
    this.localConfig = config
    this.siteConfig = siteConfig
    this.dryRun = false
  }
}

function make(config: LoopressLocalConfig, argv: string[] = [], envName = 'production') {
  const cmd = new TestPush(argv, fakeOclifConfig)
  cmd.setup(config, makeEnv(envName, 'https://acme.com'))
  const logs = silenceLogs(cmd)
  const get = vi.fn()
  const post = vi.fn().mockResolvedValue(SYNC_OK)
  const put = vi.fn().mockResolvedValue({})
  const del = vi.fn().mockResolvedValue({})
  // 404 on the instance lock = nothing managed yet.
  const lock404 = notFoundError()
  get.mockImplementation(async (path: string) => {
    if (path === 'loopress/v1/composer/lock') throw lock404
    return []
  })
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {delete: del, get, post, put}
  return {cmd, del, get, logs, post, put}
}

const native = (slug: string, version = '1.0.0', status = 'active') => ({
  name: slug,
  plugin: `${slug}/${slug}.php`,
  status,
  version,
})

describe('plugin push', () => {
  let dir: string

  beforeEach(() => {
    vi.mocked(confirmUninstall).mockReset().mockResolvedValue(true)
    requestPluginInfo.mockReset()
    requestPluginInfo.mockResolvedValue({version: '1.0.0'})
    dir = mkdtempSync(join(tmpdir(), 'lps-plugin-push-test-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  // Serves the site's plugin list, switching to `after` once the Composer sync has run, and an
  // instance lock listing `locked`.
  function site(
    {get, post}: Pick<ReturnType<typeof make>, 'get' | 'post'>,
    plugins: {after: unknown[]; before: unknown[]; locked: string[]},
  ) {
    const composerLock = lockManaging('plugin', ...plugins.locked)
    get.mockImplementation(async (path: string) => {
      if (path === 'loopress/v1/composer/lock') return {composerLock}
      return post.mock.calls.length > 0 ? plugins.after : plugins.before
    })
  }

  const statusCalls = (put: ReturnType<typeof vi.fn>) =>
    put.mock.calls.map(([path, body]) => `${String(path).split('/', 4)[3]} ${(body as {status: string}).status}`)

  describe('active state recorded in loopress.json', () => {
    it('deactivates a plugin pinned inactive, and never activates one it installs inactive', async () => {
      const {cmd, get, post, put} = make({
        plugins: {akismet: {active: false, version: '5.3.3'}, 'hello-dolly': {active: false, version: '1.7.2'}},
      })
      site(
        {get, post},
        {
          after: [native('hello-dolly', '1.7.2'), native('akismet', '5.3.3', 'inactive')],
          before: [native('hello-dolly', '1.7.2')],
          locked: ['hello-dolly'],
        },
      )

      const result = await cmd.run()

      expect(post).toHaveBeenCalledWith(
        'loopress/v1/composer/sync',
        {force: false, intent: {plugins: {akismet: '5.3.3', 'hello-dolly': '1.7.2'}}, lock: null},
        expect.anything(),
      )
      expect(statusCalls(put)).toEqual(['hello-dolly inactive'])
      expect(result.deactivated).toEqual(['hello-dolly'])
      expect(result.activated).toEqual([])
    })
  })

  describe('with a composer.json', () => {
    it('reads loopress.json and sends only its plugins when composer.json holds libraries', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3.0'}}))
      const {cmd, get, post, put} = make({plugins: {akismet: {active: false, version: '5.3.3'}, woocommerce: '9.5.0'}})
      site(
        {get, post},
        {
          after: [native('woocommerce', '9.5.0'), native('akismet', '5.3.3', 'inactive')],
          before: [native('woocommerce', '9.4.2')],
          locked: ['woocommerce'],
        },
      )

      const result = await cmd.run()

      expect(post).toHaveBeenCalledWith(
        'loopress/v1/composer/sync',
        {force: false, intent: {plugins: {akismet: '5.3.3', woocommerce: '9.5.0'}}, lock: null},
        expect.anything(),
      )
      // woocommerce is switched off for its file swap, then back on; akismet stays inactive.
      expect(statusCalls(put)).toEqual(['woocommerce inactive', 'woocommerce active'])
      expect(result.activated).toEqual(['woocommerce'])
    })

    it('refuses a plugin declared in composer.json and gives the block to paste in loopress.json', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'wpackagist-plugin/akismet': '5.3.3'}}))
      const {cmd, get, post} = make({plugins: {akismet: '5.3.3'}})

      await expect(cmd.run()).rejects.toThrow('"akismet": {"version": "5.3.3", "active": true}')
      expect(get).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
    })
  })

  it('errors when loopress.json has no plugins', async () => {
    const {cmd} = make({})
    await expect(cmd.run()).rejects.toThrow(/No plugins found/u)
  })

  it('reports clean and posts nothing when the manifest matches a managed site', async () => {
    const {cmd, get, post} = make({plugins: {akismet: '5.3.3'}})
    const lock = JSON.stringify({packages: [{name: 'wpackagist-plugin/akismet'}]})
    get.mockImplementation(async (path: string) =>
      path === 'loopress/v1/composer/lock' ? {composerLock: lock} : [native('akismet', '5.3.3')],
    )

    const result = await cmd.run()

    expect(result.status).toBe('clean')
    expect(post).not.toHaveBeenCalled()
  })

  it('records the deployment when already clean, but not on a dry run', async () => {
    const lock = JSON.stringify({packages: [{name: 'wpackagist-plugin/akismet'}]})
    const run = async (dryRun: boolean) => {
      const {cmd, get} = make({plugins: {akismet: '5.3.3'}})
      ;(cmd as unknown as {dryRun: boolean}).dryRun = dryRun
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock' ? {composerLock: lock} : [native('akismet', '5.3.3')],
      )
      const record = vi.spyOn(cmd as unknown as {recordDeployment: () => Promise<void>}, 'recordDeployment').mockResolvedValue()
      await cmd.run()
      return record
    }

    expect(await run(false)).toHaveBeenCalledWith('success')
    expect(await run(true)).not.toHaveBeenCalled()
  })

  it('refuses to take over an unmanaged plugin folder without --force', async () => {
    const {cmd, get} = make({plugins: {woocommerce: '9.4.2'}})
    get.mockImplementation(async (path: string) => {
      if (path === 'loopress/v1/composer/lock') throw notFoundError()
      return [native('woocommerce', '9.4.2')]
    })

    await expect(cmd.run()).rejects.toThrow(/--force/u)
  })

  it('refuses a downgrade without --force', async () => {
    const {cmd, get} = make({plugins: {woocommerce: '9.4.2'}})
    const lock = JSON.stringify({packages: [{name: 'wpackagist-plugin/woocommerce'}]})
    get.mockImplementation(async (path: string) =>
      path === 'loopress/v1/composer/lock' ? {composerLock: lock} : [native('woocommerce', '9.5.0')],
    )

    await expect(cmd.run()).rejects.toThrow(/downgrade/u)
  })

  it('sends the plugins intent to /composer/sync on a real push', async () => {
    const {cmd, post} = make({plugins: {akismet: '5.3.3', woocommerce: '9.4.2'}})

    await cmd.run()

    expect(post).toHaveBeenCalledWith(
      'loopress/v1/composer/sync',
      {force: false, intent: {plugins: {akismet: '5.3.3', woocommerce: '9.4.2'}}, lock: null},
      {timeoutMs: 600_000},
    )
  })

  it('saves the installed set before and after the push for `lps plugin rollback`', async () => {
    const {cmd, get, post} = make({plugins: {akismet: '5.3.3'}})
    get.mockImplementation(async (path: string) => {
      const synced = post.mock.calls.length > 0
      if (path === 'loopress/v1/composer/lock') {
        return {composerLock: JSON.stringify({packages: synced ? [{name: 'wpackagist-plugin/akismet', version: '5.3.3'}] : []})}
      }

      return synced ? [native('akismet', '5.3.3')] : []
    })

    await cmd.run()

    const snapshot = await readSnapshot(dir, 'plugin', 'production')
    expect(snapshot.beforeState).toEqual({})
    expect(snapshot.afterState).toEqual({akismet: {active: true, locked: '5.3.3', version: '5.3.3'}})
  })

  it('does not call the API on a dry run', async () => {
    const {cmd, post} = make({plugins: {akismet: '5.3.3'}})
    ;(cmd as unknown as {dryRun: boolean}).dryRun = true

    const result = await cmd.run()

    expect(post).not.toHaveBeenCalled()
    expect(result.status).toBe('dry-run')
    expect(result.installed).toEqual(['akismet'])
  })

  it('warns in a dry run only when the push uninstalls a plugin, naming each', async () => {
    const run = async (plugins: Record<string, string>) => {
      const {cmd, get, logs} = make({plugins})
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin', 'akismet', 'jetpack', 'hello-dolly')}
          : [native('akismet', '5.3.3'), native('jetpack'), native('hello-dolly')],
      )
      await cmd.run()
      return logs.warn
    }

    await expect(run({akismet: '5.3.3'})).resolves.toHaveBeenCalledWith('This push uninstalls the plugins jetpack, hello-dolly from the site.')
    await expect(run({akismet: '5.3.3', 'hello-dolly': '1.0.0', jetpack: '1.0.0'})).resolves.not.toHaveBeenCalled()
  })

  it('re-activates a plugin it deactivated for a forced takeover', async () => {
    const {cmd, get, put} = make({plugins: {woocommerce: '9.4.2'}}, ['--force'])
    get.mockImplementation(async (path: string) =>
      path === 'loopress/v1/composer/lock'
        ? {composerLock: '{"packages":[]}'}
        : [native('woocommerce', '9.4.2', 'active')],
    )

    const result = await cmd.run()

    expect(put).toHaveBeenCalledWith('wp/v2/plugins/woocommerce/woocommerce.php', {status: 'inactive'})
    expect(put).toHaveBeenCalledWith('wp/v2/plugins/woocommerce/woocommerce.php', {status: 'active'})
    expect(result.activated).toContain('woocommerce')
  })

  describe('forced takeover', () => {
    // Core's Hello Dolly: a single file the site lists under the WordPress.org slug.
    const coreHello = (status: string) => ({
      name: 'Hello Dolly',
      plugin: 'hello',
      plugin_uri: 'https://wordpress.org/plugins/hello-dolly/',
      status,
      version: '1.7.2',
    })
    const folderHello = {...native('hello-dolly', '1.7.2', 'inactive'), plugin: 'hello-dolly/hello'}

    it.each(['active', 'inactive'])(
      'replaces a %s core hello.php with the folder it installs, and activates the folder',
      async (status) => {
        const {cmd, del, get, post, put} = make({plugins: {'hello-dolly': 'latest'}}, ['--force', '--yes'])
        site({get, post}, {after: [coreHello('inactive'), folderHello], before: [coreHello(status)], locked: []})

        const result = await cmd.run()

        expect(del).toHaveBeenCalledWith('wp/v2/plugins/hello')
        expect(put).toHaveBeenLastCalledWith('wp/v2/plugins/hello-dolly/hello', {status: 'active'})
        expect(put).not.toHaveBeenCalledWith('wp/v2/plugins/hello', {status: 'active'})
        expect(result.activated).toEqual(['hello-dolly'])
      },
    )

    it('keeps going and activates nothing beside the stale copy when its deletion fails', async () => {
      const {cmd, del, get, post, put} = make({plugins: {'hello-dolly': 'latest'}}, ['--force', '--yes'])
      del.mockRejectedValue(new Error('boom'))
      site({get, post}, {after: [coreHello('inactive'), folderHello], before: [coreHello('active')], locked: []})
      const warn = vi.spyOn(cmd, 'warn').mockImplementation((input) => input)

      const result = await cmd.run()

      expect(warn).toHaveBeenCalledWith(
        'Could not delete hello: boom. hello-dolly/hello stays inactive until it is deleted: remove hello in wp-admin, then activate hello-dolly.',
      )
      expect(put).not.toHaveBeenCalledWith('wp/v2/plugins/hello-dolly/hello', {status: 'active'})
      expect(result.status).toBe('success')
    })

    it('skips a stale copy the sync already removed', async () => {
      const {cmd, del, get, post} = make({plugins: {'hello-dolly': 'latest'}}, ['--force', '--yes'])
      site({get, post}, {after: [folderHello], before: [coreHello('inactive')], locked: []})

      await cmd.run()

      expect(del).not.toHaveBeenCalled()
    })

    it('activates an inactive plugin it took over when loopress.json pins it active', async () => {
      const {cmd, del, get, post, put} = make({plugins: {akismet: '5.3.3'}}, ['--force'])
      const akismet = (version: string) => native('akismet', version, 'inactive')
      site({get, post}, {after: [akismet('5.3.3')], before: [akismet('5.0')], locked: []})

      const result = await cmd.run()

      expect(statusCalls(put)).toEqual(['akismet active'])
      expect(del).not.toHaveBeenCalled()
      expect(result.activated).toEqual(['akismet'])
    })

    it('leaves a taken-over plugin inactive when loopress.json pins it inactive', async () => {
      const {cmd, get, post, put} = make({plugins: {akismet: {active: false, version: '5.3.3'}}}, ['--force'])
      site(
        {get, post},
        {after: [native('akismet', '5.3.3', 'inactive')], before: [native('akismet', '5.0', 'active')], locked: []},
      )

      await cmd.run()

      expect(statusCalls(put)).toEqual(['akismet inactive'])
    })

    it('activates the folder copy when a previous push left both copies', async () => {
      const {cmd, get, post, put} = make({plugins: {'hello-dolly': '1.7.2'}})
      site({get, post}, {after: [], before: [coreHello('inactive'), folderHello], locked: ['hello-dolly']})

      await cmd.run()

      expect(put).toHaveBeenCalledWith('wp/v2/plugins/hello-dolly/hello', {status: 'active'})
      expect(put).not.toHaveBeenCalledWith('wp/v2/plugins/hello', {status: 'active'})
    })
  })

  it('refuses a plugin pin with an unknown key', async () => {
    const config: Record<string, unknown> = {plugins: {akismet: {activate: false, version: '5.3.3'}}}
    const {cmd, post} = make(config)

    await expect(cmd.run()).rejects.toThrow(/unknown key\(s\) "activate" \(did you mean "active"\?\)/u)
    expect(post).not.toHaveBeenCalled()
  })

  it('activates a plugin freshly installed by this push', async () => {
    const {cmd, get, put} = make({plugins: {akismet: '5.3.3'}})
    let pluginsCalls = 0
    get.mockImplementation(async (path: string) => {
      if (path === 'loopress/v1/composer/lock') throw notFoundError()
      pluginsCalls += 1
      // Not installed yet on the pre-sync fetch; present (inactive) once sync() installs it.
      return pluginsCalls === 1 ? [] : [native('akismet', '5.3.3', 'inactive')]
    })

    const result = await cmd.run()

    expect(put).toHaveBeenCalledWith('wp/v2/plugins/akismet/akismet.php', {status: 'active'})
    expect(result.activated).toContain('akismet')
  })

  describe('plugin dependencies', () => {
    // WordPress core's REST answer when `Requires Plugins` are not all active.
    const missingDeps = (notInstalled: Record<string, string> = {}) =>
      new Error('500', {
        cause: {
          response: {
            body: JSON.stringify({
              additional_data: [{not_installed: notInstalled}],
              code: 'plugin_missing_dependencies',
              data: {status: 500},
            }),
            statusCode: 500,
          },
        },
      })

    it('retries a plugin WordPress refused until its dependency is active', async () => {
      const {cmd, get, post, put} = make({plugins: {'dokan-lite': 'latest', woocommerce: 'latest'}})
      site(
        {get, post},
        {
          after: [native('dokan-lite', '1.0.0', 'inactive'), native('woocommerce', '1.0.0', 'inactive')],
          before: [],
          locked: [],
        },
      )
      let wooActive = false
      put.mockImplementation(async (path: string) => {
        if (path.startsWith('wp/v2/plugins/woocommerce')) wooActive = true
        else if (!wooActive) throw missingDeps()
        return {}
      })

      const result = await cmd.run()

      expect(statusCalls(put)).toEqual(['dokan-lite active', 'woocommerce active', 'dokan-lite active'])
      expect(result.activated).toEqual(['dokan-lite', 'woocommerce'])
    })

    it('names the missing dependency when no activation can make progress', async () => {
      const {cmd, get, post, put} = make({plugins: {'dokan-lite': 'latest'}})
      site({get, post}, {after: [native('dokan-lite', '1.0.0', 'inactive')], before: [], locked: []})
      put.mockRejectedValue(missingDeps({woocommerce: 'WooCommerce'}))

      await expect(cmd.run()).rejects.toThrow(
        'Could not activate dokan-lite: WordPress reports required plugins missing or inactive. Not installed: woocommerce.',
      )
    })

    it('still throws any other activation error', async () => {
      const {cmd, get, post, put} = make({plugins: {akismet: 'latest'}})
      site({get, post}, {after: [native('akismet', '1.0.0', 'inactive')], before: [], locked: []})
      put.mockRejectedValue(new Error('boom'))

      await expect(cmd.run()).rejects.toThrow('boom')
    })
  })

  it('restores the plugins it deactivated when the sync fails', async () => {
    const {cmd, get, post, put} = make({plugins: {woocommerce: '9.4.2'}}, ['--force'])
    get.mockImplementation(async (path: string) =>
      path === 'loopress/v1/composer/lock'
        ? {composerLock: '{"packages":[]}'}
        : [native('woocommerce', '9.4.2', 'active')],
    )
    post.mockRejectedValue(new Error('composer blew up'))

    await expect(cmd.run()).rejects.toThrow(/composer blew up/u)

    expect(put).toHaveBeenCalledWith('wp/v2/plugins/woocommerce/woocommerce.php', {status: 'inactive'})
    expect(put).toHaveBeenCalledWith('wp/v2/plugins/woocommerce/woocommerce.php', {status: 'active'})
  })

  describe('plan, prune, removal and sync edge cases', () => {
    beforeEach(() => {
      vi.mocked(confirmUninstall).mockReset().mockResolvedValue(true)
    })

    function lines(logs: ReturnType<typeof silenceLogs>): string[] {
      return logs.log.mock.calls.map(([line]) => String(line))
    }

    it('logs one plan section per kind of change, then the sync output', async () => {
      const {cmd, get, logs, post} = make({plugins: {akismet: '5.3.3', hello: '1.0.0', woocommerce: '9.4.2'}})
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin', 'hello', 'woocommerce', 'jetpack')}
          : [native('hello', '1.0.0', 'inactive'), native('woocommerce', '9.3.0'), native('jetpack', '1.0.0')],
      )
      // No `removed` in the response: falls back to the uninstalls the plan previewed.
      post.mockResolvedValue({...SYNC_OK, output: '  Installed akismet  \n', removed: undefined})

      const result = await cmd.run()

      expect(lines(logs)).toEqual(
        expect.arrayContaining([
          'Pushing plugins to https://acme.com',
          '\nTo install (1):',
          '  + akismet 5.3.3',
          '\nTo re-pin (1):',
          '  ~ woocommerce 9.3.0 to 9.4.2',
          '\nTo activate (1):',
          '  ↑ hello',
          '\nTo uninstall (1):',
          '  - jetpack',
          '  ⊘ deactivating jetpack',
          'Installed akismet',
          'Plugins synced.',
        ]),
      )
      expect(lines(logs)).not.toContain('\nTo take over (0):')
      expect(result).toEqual({
        activated: ['woocommerce', 'hello'],
        deactivated: [],
        installed: ['akismet'],
        pinned: ['woocommerce'],
        pruneSkipped: [],
        pruned: [],
        removed: ['jetpack'],
        status: 'success',
      })
      expect(confirmUninstall).toHaveBeenCalledWith(['jetpack'], false)
    })

    it('takes the removed list from the server response when it returns one', async () => {
      const {cmd, get, post} = make({plugins: {akismet: '5.3.3'}})
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin', 'akismet', 'jetpack')}
          : [native('akismet', '5.3.3')],
      )
      post.mockResolvedValue({...SYNC_OK, removed: ['jetpack', 'other']})

      const result = await cmd.run()

      expect(result.removed).toEqual(['jetpack', 'other'])
    })

    it('does not log an empty sync output', async () => {
      const {cmd, logs, post} = make({plugins: {akismet: '5.3.3'}})
      post.mockResolvedValue({...SYNC_OK, output: ' '.repeat(3)})

      await cmd.run()

      expect(lines(logs)).not.toContain('')
      expect(lines(logs)).toContain('Plugins synced.')
    })

    it('aborts before touching the site when the uninstall is declined', async () => {
      vi.mocked(confirmUninstall).mockResolvedValue(false)
      const {cmd, get, post, put} = make({plugins: {akismet: '5.3.3'}})
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin', 'akismet', 'jetpack')}
          : [native('akismet', '5.3.3'), native('jetpack')],
      )

      await expect(cmd.run()).rejects.toThrow('Aborted.')
      expect(put).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
    })

    it('passes --yes through to the uninstall confirmation', async () => {
      const {cmd} = make({plugins: {akismet: '5.3.3'}}, ['--yes'])
      ;(cmd as unknown as {yes: boolean}).yes = true

      await cmd.run()

      expect(confirmUninstall).toHaveBeenCalledWith([], true)
    })

    it('deactivates untracked active plugins with --prune, and reports them as pruned', async () => {
      const {cmd, get, logs, post, put} = make({plugins: {akismet: '5.3.3'}}, ['--prune'])
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin', 'akismet')}
          : [native('akismet', '5.3.3'), native('hello', '1.0.0'), native('dormant', '1.0.0', 'inactive')],
      )

      const result = await cmd.run()

      expect(post).toHaveBeenCalled()
      expect(put).toHaveBeenCalledTimes(1)
      expect(put).toHaveBeenCalledWith('wp/v2/plugins/hello/hello.php', {status: 'inactive'})
      expect(lines(logs)).toEqual(expect.arrayContaining(['\nTo deactivate (--prune) (1):', '  ⊘ hello']))
      expect(result.pruned).toEqual(['hello'])
    })

    it('skips unknown and unverifiable plugins with --prune, one line each', async () => {
      const {cmd, get, logs, put} = make({plugins: {akismet: '5.3.3'}}, ['--prune'])
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin', 'akismet')}
          : [native('akismet', '5.3.3'), native('hello'), native('acf-pro'), native('flaky')],
      )
      requestPluginInfo.mockImplementation(async (slug: string) => {
        if (slug === 'acf-pro') return null
        if (slug === 'flaky') throw new Error('timeout')
        return {version: '1.0.0'}
      })

      const result = await cmd.run()

      expect(put).toHaveBeenCalledTimes(1)
      expect(put).toHaveBeenCalledWith('wp/v2/plugins/hello/hello.php', {status: 'inactive'})
      expect(lines(logs)).toEqual(
        expect.arrayContaining([
          "skipped acf-pro: not on WordPress.org, Loopress doesn't manage it",
          "skipped flaky: could not check WordPress.org, left untouched",
        ]),
      )
      expect(result.pruned).toEqual(['hello'])
      expect(result.pruneSkipped).toEqual(['acf-pro', 'flaky'])
    })

    it('leaves untracked plugins alone without --prune, and then has nothing to do', async () => {
      const {cmd, get, logs, post} = make({plugins: {akismet: '5.3.3'}})
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin', 'akismet')}
          : [native('akismet', '5.3.3'), native('hello', '1.0.0')],
      )

      const result = await cmd.run()

      expect(post).not.toHaveBeenCalled()
      expect(lines(logs)).toContain('Everything is already clean.')
      expect(result).toEqual({
        activated: [],
        deactivated: [],
        installed: [],
        pinned: [],
        pruneSkipped: [],
        pruned: [],
        removed: [],
        status: 'clean',
      })
    })

    it('still syncs a manifest pinned to "latest" that shows no drift, to pick up a newer release', async () => {
      const {cmd, get, logs, post} = make({plugins: {akismet: 'latest'}})
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock' ? {composerLock: lockManaging('plugin', 'akismet')} : [native('akismet', '5.3.3')],
      )

      const result = await cmd.run()

      expect(lines(logs)).toContain('Refreshing plugins not pinned to an exact version to their newest releases.')
      expect(post).toHaveBeenCalled()
      expect(result.status).toBe('success')
    })

    it('does not log the "latest" refresh line when there is real drift to push', async () => {
      const {cmd, logs} = make({plugins: {akismet: 'latest', hello: '1.0.0'}})

      await cmd.run()

      expect(lines(logs)).not.toContain('Refreshing plugins not pinned to an exact version to their newest releases.')
    })

    it('lists the take-over section and reports collisions as installed with --force, including on a dry run', async () => {
      const {cmd, get, logs} = make({plugins: {woocommerce: '9.4.2'}}, ['--force'])
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock' ? {composerLock: lockManaging('plugin')} : [native('woocommerce', '9.4.2')],
      )

      const result = await cmd.run()

      expect(lines(logs)).toEqual(
        expect.arrayContaining(['\nTo take over (1):', '  ! woocommerce (installed outside Loopress)']),
      )
      expect(result.installed).toEqual(['woocommerce'])
    })

    it('names every colliding plugin and its version in the refusal', async () => {
      const {cmd, get} = make({plugins: {akismet: '5.3.3', woocommerce: '9.4.2'}})
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin')}
          : [native('woocommerce', '9.4.2'), native('akismet', '5.0.0')],
      )

      await expect(cmd.run()).rejects.toThrow(
        /^2 plugin\(s\) are already installed outside Loopress: (woocommerce \(9\.4\.2\), akismet \(5\.0\.0\)|akismet \(5\.0\.0\), woocommerce \(9\.4\.2\))\. Re-run with `--force`, keeping the other flags you passed \(such as `--env` and `--dry-run`\), to let Loopress manage them \(this replaces their files with the WPackagist build, local modifications are lost\), or remove them from loopress\.json\.$/u,
      )
    })

    it('names the downgrade in the refusal', async () => {
      const {cmd, get} = make({plugins: {woocommerce: '9.4.2'}})
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock' ? {composerLock: lockManaging('plugin', 'woocommerce')} : [native('woocommerce', '9.5.0')],
      )

      await expect(cmd.run()).rejects.toThrow(
        'Refusing to downgrade: woocommerce 9.5.0 to 9.4.2. A downgrade only replaces plugin files, it does not undo database migrations the newer version ran, which can break the site. Re-run with `--force`, keeping the other flags you passed, or bump the version in loopress.json.',
      )
    })

    it('names every downgrade, comma separated', async () => {
      const {cmd, get} = make({plugins: {akismet: '5.0.0', woocommerce: '9.4.2'}})
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock'
          ? {composerLock: lockManaging('plugin', 'woocommerce', 'akismet')}
          : [native('woocommerce', '9.5.0'), native('akismet', '5.3.3')],
      )

      await expect(cmd.run()).rejects.toThrow(/^Refusing to downgrade: (woocommerce 9\.5\.0 to 9\.4\.2, akismet 5\.3\.3 to 5\.0\.0|akismet 5\.3\.3 to 5\.0\.0, woocommerce 9\.5\.0 to 9\.4\.2)\. /u)
    })

    it('lets a downgrade through with --force', async () => {
      const {cmd, get, post} = make({plugins: {woocommerce: '9.4.2'}}, ['--force'])
      get.mockImplementation(async (path: string) =>
        path === 'loopress/v1/composer/lock' ? {composerLock: lockManaging('plugin', 'woocommerce')} : [native('woocommerce', '9.5.0')],
      )

      await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/composer/sync', expect.objectContaining({force: true}), {
        timeoutMs: 600_000,
      })
    })

    it('turns a 422 unmanaged-plugins refusal from the site into an actionable error', async () => {
      const {cmd, post} = make({plugins: {akismet: '5.3.3'}})
      post.mockRejectedValue(
        new Error('422', {
          cause: {
            response: {
              body: JSON.stringify({
                collisions: [{slug: 'akismet'}, {slug: 'hello'}],
                error: 'unmanaged_plugins_present',
              }),
              statusCode: 422,
            },
          },
        }),
      )

      await expect(cmd.run()).rejects.toThrow(
        'The site rejected the push: akismet, hello installed outside Loopress. Re-run with `--force`, keeping the other flags you passed.',
      )
    })

    it('rethrows a failure reading the instance lock that is not a 404', async () => {
      const {cmd, get} = make({plugins: {akismet: '5.3.3'}})
      get.mockImplementation(async (path: string) => {
        if (path === 'loopress/v1/composer/lock')
          throw new Error('server error', {cause: {response: {statusCode: 500}}})
        return []
      })

      await expect(cmd.run()).rejects.toThrow('server error')
    })

    it('skips activating a freshly installed plugin that still is not listed after the sync', async () => {
      const {cmd, put} = make({plugins: {akismet: '5.3.3'}})

      const result = await cmd.run()

      expect(put).not.toHaveBeenCalled()
      expect(result.activated).toEqual([])
    })
  })
  it('lists every invalid pin, semicolon separated', async () => {
    const {cmd} = make({plugins: {akismet: {activate: true, version: '5.3.3'}, woocommerce: {activate: false, version: '9.4.2'}} as unknown as NonNullable<LoopressLocalConfig['plugins']>})

    await expect(cmd.run()).rejects.toThrow(/^Invalid loopress\.json: [^;]*akismet[^;]*; [^;]*woocommerce[^;]*\. Fix it, then push again\.$/u)
  })

  it('prints JSON with --json', () => {
    expect(Push.enableJsonFlag).toBe(true)
  })

  it('answers with nothing done when the site already matches', async () => {
    const {cmd, get, post} = make({plugins: {akismet: '5.3.3'}})
    site({get, post}, {after: [], before: [native('akismet', '5.3.3')], locked: ['akismet']})

    expect(await cmd.run()).toEqual({activated: [], deactivated: [], installed: [], pinned: [], pruned: [], pruneSkipped: [], removed: [], status: 'clean'})
  })

  it('still refreshes the floating pins of a manifest that mixes them with exact ones', async () => {
    const {cmd, get, logs, post} = make({plugins: {akismet: '5.3.3', woocommerce: 'latest'}})
    const plugins = [native('akismet', '5.3.3'), native('woocommerce', '9.4.2')]
    site({get, post}, {after: plugins, before: plugins, locked: ['akismet', 'woocommerce']})

    await cmd.run()

    expect(post.mock.calls.filter(([path]) => path === 'loopress/v1/composer/sync')).toHaveLength(1)
    expect(logs.log).toHaveBeenCalledWith('Refreshing plugins not pinned to an exact version to their newest releases.')
  })

  it('only switches a plugin off when that is the one change', async () => {
    const {cmd, get, logs, post, put} = make({plugins: {akismet: {active: false, version: '5.3.3'}}})
    site({get, post}, {after: [], before: [native('akismet', '5.3.3')], locked: ['akismet']})

    expect(await cmd.run()).toMatchObject({deactivated: ['akismet'], status: 'success'})

    expect(statusCalls(put)).toEqual(['akismet inactive'])
    expect(logs.log).toHaveBeenCalledWith('\nTo deactivate (1):')
    expect(logs.log).toHaveBeenCalledWith('  ↓ akismet')
    expect(logs.log.mock.calls.flat().filter((line) => String(line).startsWith('\n'))).toHaveLength(1)
  })

  it('activates an inactive plugin it moves to another version, and no other inactive one', async () => {
    const before = [native('akismet', '5.3.2', 'inactive'), native('off', '1.0.0', 'inactive'), native('stray', '1.0.0', 'inactive')]
    const {cmd, get, logs, post, put} = make({plugins: {akismet: '5.3.3', off: {active: false, version: '1.0.0'}}})
    site({get, post}, {after: [], before, locked: ['akismet', 'off']})

    expect(await cmd.run()).toMatchObject({activated: ['akismet'], pinned: ['akismet']})

    expect(statusCalls(put)).toEqual(['akismet active'])
    expect(logs.log).toHaveBeenCalledWith('  ⊙ activating akismet')
  })

  it('switches a plugin it took over back on once, beside one it re-pinned', async () => {
    const {cmd, get, post, put} = make({plugins: {akismet: '5.3.3', woocommerce: '9.4.2'}}, ['--force', '--yes'])
    site(
      {get, post},
      {after: [native('akismet', '5.3.3', 'inactive'), native('woocommerce', '9.4.2', 'inactive')], before: [native('akismet', '5.3.2'), native('woocommerce', '9.4.2')], locked: ['akismet']},
    )

    await cmd.run()

    expect(statusCalls(put)).toEqual(['akismet inactive', 'woocommerce inactive', 'akismet active', 'woocommerce active'])
  })

  // WordPress writes `active_plugins` whole: two switches at the same time lose one of them.
  it('never switches two plugins at the same time', async () => {
    const slugs = ['a', 'b', 'c']
    const {cmd, get, post, put} = make({plugins: Object.fromEntries(slugs.map((slug) => [slug, '2.0.0']))})
    site({get, post}, {after: [], before: slugs.map((slug) => native(slug)), locked: slugs})
    let running = 0
    let most = 0
    put.mockImplementation(async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => {
        setImmediate(resolve)
      })
      running -= 1
    })

    await cmd.run()

    expect(put).toHaveBeenCalledTimes(6)
    expect(most).toBe(1)
  })

  it('says which plugins cannot be activated, what they need, and how to add it', async () => {
    const {cmd, get, post, put} = make({plugins: {a: 'latest', b: 'latest'}})
    site({get, post}, {after: [native('a', '1.0.0', 'inactive'), native('b', '1.0.0', 'inactive')], before: [], locked: []})
    const refusal = (needs: string[]) => {
      const body = JSON.stringify({additional_data: [{not_installed: Object.fromEntries(needs.map((slug) => [slug, slug]))}], code: 'plugin_missing_dependencies'})
      return new Error('500', {cause: {response: {body, statusCode: 500}}})
    }

    put.mockImplementation(async (path: string) => {
      throw refusal(path.includes('/a/') ? ['woocommerce', 'x'] : ['woocommerce'])
    })
    await expect(cmd.run()).rejects.toMatchObject({
      message:
        'Could not activate a, b: WordPress reports required plugins missing or inactive. Not installed: woocommerce, x. ' +
        'Add them with `lps plugin add <slug>`, then push again.',
    })

    const inactive = make({plugins: {a: 'latest'}})
    site(inactive, {after: [native('a', '1.0.0', 'inactive')], before: [], locked: []})
    inactive.put.mockRejectedValue(refusal([]))
    await expect(inactive.cmd.run()).rejects.toMatchObject({
      message: 'Could not activate a: WordPress reports required plugins missing or inactive. Add them with `lps plugin add <slug>`, then push again.',
    })
  })

  it('says which copy it removes when it takes a plugin over, and leaves the other plugins alone', async () => {
    const single = {name: 'Hello Dolly', plugin: 'hello', plugin_uri: 'https://wordpress.org/plugins/hello-dolly/', status: 'inactive', version: '1.7.2'}
    const folder = {...native('hello-dolly', '1.7.2', 'inactive'), plugin: 'hello-dolly/hello'}
    const other = native('other')
    const {cmd, del, get, logs, post} = make({plugins: {'hello-dolly': 'latest'}}, ['--force', '--yes'])
    site({get, post}, {after: [single, folder, other], before: [single, other], locked: []})

    await cmd.run()

    expect(del.mock.calls).toEqual([['wp/v2/plugins/hello']])
    expect(logs.log).toHaveBeenCalledWith('  ✕ removing hello (replaced by hello-dolly/hello)')
  })

  it('never prunes a plugin WordPress.org closed', async () => {
    requestPluginInfo.mockImplementation(async (slug: string) => (slug === 'shut' ? {error: 'closed'} : {error: 'other'}))
    const {cmd, get, logs, post, put} = make({plugins: {akismet: '5.3.3'}}, ['--prune'])
    const plugins = [native('akismet', '5.3.3'), native('shut'), native('open')]
    site({get, post}, {after: plugins, before: plugins, locked: ['akismet']})

    expect(await cmd.run()).toMatchObject({pruned: ['open'], pruneSkipped: ['shut']})

    expect(statusCalls(put)).toEqual(['open inactive'])
    expect(logs.log).toHaveBeenCalledWith("skipped shut: not on WordPress.org, Loopress doesn't manage it")
  })
})
