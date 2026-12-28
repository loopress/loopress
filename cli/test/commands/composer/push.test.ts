import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import ComposerPush from '../../../src/commands/composer/push.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

const OK = {composerJson: '{}', composerLock: null, message: 'ok', output: '', removed: []}

class TestComposerPush extends ComposerPush {
  deployments: string[] = []

  protected override async recordDeployment(status: 'failure' | 'success'): Promise<void> {
    this.deployments.push(status)
  }

  setup(options: {dryRun: boolean; siteConfig: EnvironmentConfig}) {
    this.dryRun = options.dryRun
    this.siteConfig = options.siteConfig
    this.localConfig = {}
  }
}

function make(dryRun: boolean, argv: string[] = [], envName = 'production') {
  const cmd = new TestComposerPush(argv, fakeOclifConfig)
  cmd.setup({dryRun, siteConfig: makeEnv(envName, 'https://acme.com')})
  const logs = silenceLogs(cmd)
  const post = vi.fn().mockResolvedValue(OK)
  const get = vi.fn().mockResolvedValue({composerJson: '{"require":{}}'})
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, post}
  return {cmd, get, logs, post}
}

describe('composer push', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-composer-push-test-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('fails when there is no composer.json', async () => {
    const {cmd} = make(false)
    await expect(cmd.run()).rejects.toThrow(/No composer\.json found/u)
  })

  it('does not call the API on dry-run', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3.0'}}))
    const {cmd, logs, post} = make(true)

    await cmd.run()

    expect(post).not.toHaveBeenCalled()
    expect(cmd.deployments).toEqual([])
    expect(logs.log).toHaveBeenCalledWith('Pushing composer.json (1 package) to https://acme.com')
  })

  it('refuses a plugin or theme in composer.json, with the block to paste in loopress.json', async () => {
    writeFileSync(
      join(dir, 'composer.json'),
      JSON.stringify({require: {'monolog/monolog': '^3.0', 'wpackagist-plugin/akismet': '5.3.3', 'wpackagist-theme/generatepress': '3.4.0'}}),
    )
    const {cmd, post} = make(false)

    await expect(cmd.run()).rejects.toThrow(/"akismet": \{"version": "5\.3\.3", "active": true\}[\s\S]*"generatepress": "3\.4\.0"/u)
    expect(post).not.toHaveBeenCalled()
  })

  it('sends the libraries only, so the plugins and themes of the site are left as they are', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'composer/installers': '^2.0', 'monolog/monolog': '^3.0'}}))
    writeFileSync(join(dir, 'composer.lock'), '{"packages": []}')
    const {cmd, post} = make(false)

    await cmd.run()

    expect(post).toHaveBeenCalledWith(
      'loopress/v1/composer/sync',
      {force: false, intent: {libraries: {'monolog/monolog': '^3.0'}}, lock: '{"packages": []}'},
      {timeoutMs: 600_000},
    )
    expect(cmd.deployments).toEqual(['success'])
  })

  it.each([
    ['production', {libraries: {'monolog/monolog': '^3.0'}}],
    // `libraries` carries require-dev too, for a plugin that ignores `librariesDev`.
    ['local', {libraries: {'monolog/monolog': '^3.0', 'phpunit/phpunit': '^11.0'}, librariesDev: {'phpunit/phpunit': '^11.0'}}],
  ])('sends require-dev as its own section to the local environment only (%s)', async (envName, intent) => {
    writeFileSync(
      join(dir, 'composer.json'),
      JSON.stringify({require: {'monolog/monolog': '^3.0'}, 'require-dev': {'phpunit/phpunit': '^11.0'}}),
    )
    const {cmd, post} = make(false, [], envName)

    await cmd.run()

    expect((post.mock.calls[0]?.[1] as {intent: unknown}).intent).toEqual(intent)
  })

  it('sends lock: null when composer.lock is missing', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
    const {cmd, post} = make(false)

    await cmd.run()

    expect(post).toHaveBeenCalledWith(
      'loopress/v1/composer/sync',
      expect.objectContaining({lock: null}),
      expect.anything(),
    )
  })

  it('refuses a local environment whose site says it is production, sending nothing', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}, 'require-dev': {'phpunit/phpunit': '^11.0'}}))
    const {cmd, get, post} = make(false, [], 'local')
    get.mockResolvedValue({environmentType: 'production', resources: []})

    await expect(cmd.run()).rejects.toThrow(/configured as type "local", but the site says "production"/u)
    expect(post).not.toHaveBeenCalled()
  })

  it('accepts a local environment whose site says local or development', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}, 'require-dev': {'phpunit/phpunit': '^11.0'}}))
    for (const environmentType of ['local', 'development']) {
      const {cmd, get, post} = make(false, [], 'local')
      get.mockResolvedValue({composerJson: '{"require":{}}', environmentType, resources: []})
      // eslint-disable-next-line no-await-in-loop -- one site at a time
      await cmd.run()
      expect(post).toHaveBeenCalled()
    }
  })

  it('reports lock drift when the server resolved different versions than the local lock', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3.0'}}))
    writeFileSync(join(dir, 'composer.lock'), '{"packages":[{"name":"monolog/monolog","version":"3.5.0"}]}')
    const {cmd, logs, post} = make(false)
    post.mockResolvedValue({
      ...OK,
      lockDrift: [
        {from: '3.5.0', name: 'monolog/monolog', to: '3.7.0'},
        {from: '1.0.0', name: 'psr/log', to: null},
      ],
    })

    const result = await cmd.run()

    expect(result.lockDrift).toHaveLength(2)
    expect(logs.log).toHaveBeenCalledWith('  monolog/monolog: 3.5.0 -> 3.7.0')
    expect(logs.log).toHaveBeenCalledWith('  psr/log: 1.0.0 -> (removed)')
    expect(logs.log).toHaveBeenCalledWith('Run `lps composer pull` to update your local composer.json and composer.lock.')
  })

  it('says nothing about drift when the server reports none', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
    writeFileSync(join(dir, 'composer.lock'), '{"packages":[]}')
    const {cmd, logs, post} = make(false)
    post.mockResolvedValue({...OK, lockDrift: []})

    await cmd.run()

    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('different version'))
  })

  it('explains the run may still be in progress when the sync call times out', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
    const {cmd, post} = make(false)
    post.mockRejectedValue(
      new Error('Request timed out after 600s. Is the site reachable?', {cause: {name: 'TimeoutError'}}),
    )

    await expect(cmd.run()).rejects.toThrow(/may still be in progress/u)
  })

  it('tells the user to use --force when the server reports an unmanaged-package collision', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3.0'}}))
    const {cmd, post} = make(false)
    post.mockRejectedValue(
      new Error('rejected', {
        cause: {
          response: {
            body: JSON.stringify({collisions: [{slug: 'woocommerce'}], error: 'unmanaged_plugins_present'}),
            statusCode: 422,
          },
        },
      }),
    )

    await expect(cmd.run()).rejects.toThrow(/--force/u)
  })

  it('logs the whole run, with a lock and the trimmed server output, for a single drifted package', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3.0', 'psr/log': '^3.0'}}))
    writeFileSync(join(dir, 'composer.lock'), '{"packages":[]}')
    const {cmd, logs, post} = make(false, ['--force'])
    post.mockResolvedValue({...OK, lockDrift: [{from: null, name: 'psr/log', to: '3.0.0'}], output: '  Installing psr/log  \n'})

    const result = await cmd.run()

    expect(logs.log.mock.calls.map(([line]) => line)).toEqual([
      'Pushing composer.json (2 packages) to https://acme.com',
      '  + composer.lock sent for drift comparison (the server resolves versions from composer.json)',
      'Running Composer on the server, this can take a few minutes...',
      'Installing psr/log',
      'Composer run completed on the server.',
      '',
      'The server resolved 1 package to a different version than your local composer.lock:',
      '  psr/log: (absent) -> 3.0.0',
      'Run `lps composer pull` to update your local composer.json and composer.lock.',
    ])
    expect(post).toHaveBeenCalledWith('loopress/v1/composer/sync', expect.objectContaining({force: true, lock: '{"packages":[]}'}), {timeoutMs: 600_000})
    expect(result).toEqual({collisions: [], hasLock: true, lockDrift: [{from: null, name: 'psr/log', to: '3.0.0'}], packageCount: 2, removed: [], status: 'success'})
    expect(cmd.deployments).toEqual(['success'])
  })

  it('treats a missing require map and a missing lockDrift as empty', async () => {
    writeFileSync(join(dir, 'composer.json'), '{}')
    const {cmd, logs, post} = make(false)
    post.mockResolvedValue({...OK, output: ' '.repeat(3)})

    const result = await cmd.run()

    expect(result).toEqual({collisions: [], hasLock: false, lockDrift: [], packageCount: 0, removed: [], status: 'success'})
    expect(logs.log).toHaveBeenCalledWith('Pushing composer.json (0 packages) to https://acme.com')
    expect(logs.log).not.toHaveBeenCalledWith('')
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('composer.lock sent'))
  })

  describe('when the site already has this composer.json and composer.lock', () => {
    const json = JSON.stringify({require: {'monolog/monolog': '^3.0'}})
    const lock = JSON.stringify({packages: [{name: 'monolog/monolog', version: '3.0.0'}]})

    function inSync(argv: string[] = []) {
      writeFileSync(join(dir, 'composer.json'), json)
      writeFileSync(join(dir, 'composer.lock'), lock)
      const made = make(false, argv)
      made.get.mockImplementation(async (path: string) => (path.endsWith('/lock') ? {composerLock: lock} : {composerJson: json}))
      return made
    }

    it('does not run Composer', async () => {
      const {cmd, logs, post} = inSync()

      const result = await cmd.run()

      expect(post).not.toHaveBeenCalled()
      expect(logs.log).toHaveBeenCalledWith('composer.json and composer.lock already match the site, Composer not run.')
      expect(result).toMatchObject({removed: [], status: 'success'})
    })

    it('still runs it with --force', async () => {
      const {cmd, post} = inSync(['--force'])

      await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/composer/sync', expect.objectContaining({force: true}), expect.anything())
    })
  })

  it('returns a dry-run result that still reports the local lock', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
    writeFileSync(join(dir, 'composer.lock'), '{}')
    const {cmd} = make(true)

    await expect(cmd.run()).resolves.toEqual({collisions: [], hasLock: true, lockDrift: [], packageCount: 0, removed: [], status: 'dry-run'})
  })

  describe('libraries the push removes', () => {
    const SITE = JSON.stringify({require: {'composer/installers': '^2', 'monolog/monolog': '^3', 'wpackagist-plugin/x': '*', 'guzzlehttp/guzzle': '^7'}})

    function withSite(dryRun: boolean, argv: string[] = [], envName = 'production') {
      const made = make(dryRun, [], envName)
      ;(made.cmd as unknown as {yes: boolean}).yes = argv.includes('--yes')
      made.get.mockResolvedValue({composerJson: SITE})
      return made
    }

    it('lists them in the dry run, with no write', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3'}}))
      const {cmd, logs, post} = withSite(true)

      await expect(cmd.run()).resolves.toMatchObject({removed: ['guzzlehttp/guzzle'], status: 'dry-run'})
      expect(logs.log).toHaveBeenCalledWith('[dry-run] Would remove from the site: guzzlehttp/guzzle')
      expect(post).not.toHaveBeenCalled()
    })

    it('warns in the dry run, naming each library it uninstalls', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
      const {cmd, logs} = withSite(true)

      await cmd.run()

      expect(logs.warn).toHaveBeenCalledWith('This push drops the PHP libraries guzzlehttp/guzzle, monolog/monolog from composer.json: Composer uninstalls what nothing else requires, dependencies not named here included.')
    })

    it('does not warn when the dry run removes no library', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'composer/installers': '^2', 'guzzlehttp/guzzle': '^7', 'monolog/monolog': '^3'}}))
      const {cmd, logs} = withSite(true)

      await cmd.run()

      expect(logs.warn).not.toHaveBeenCalled()
    })

    it('stops without --yes when there is no terminal to confirm', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3'}}))
      const {cmd, post} = withSite(false)

      await expect(cmd.run()).rejects.toThrow(/uninstall guzzlehttp\/guzzle.*--yes/u)
      expect(post).not.toHaveBeenCalled()
    })

    it('goes on with --yes and lists them', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3'}}))
      const {cmd, logs, post} = withSite(false, ['--yes'])

      await expect(cmd.run()).resolves.toMatchObject({removed: ['guzzlehttp/guzzle']})
      expect(logs.log).toHaveBeenCalledWith('Removing from the site: guzzlehttp/guzzle')
      expect(post).toHaveBeenCalledOnce()
    })

    it('refuses a composer.json with no "require" while the site has libraries', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({requre: {'monolog/monolog': '^3'}}))
      const {cmd, post} = withSite(false, ['--yes'])

      await expect(cmd.run()).rejects.toThrow(/no "require" key.*2 libraries/u)
      expect(post).not.toHaveBeenCalled()
    })

    it('stops when the site composer.json cannot be read', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
      const {cmd, get, post} = withSite(false, ['--yes'])
      get.mockRejectedValue(new Error('boom'))

      await expect(cmd.run()).rejects.toThrow(/removes is unknown/u)
      expect(post).not.toHaveBeenCalled()
    })

    it('counts require-dev libraries for the missing "require" refusal on a local site', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({requre: {}}))
      const {cmd, get, post} = withSite(false, ['--yes'], 'local')
      get.mockResolvedValue({composerJson: JSON.stringify({require: {}, 'require-dev': {'psr/log': '^3'}})})

      await expect(cmd.run()).rejects.toThrow(/no "require" key.*1 library/u)
      expect(post).not.toHaveBeenCalled()
    })

    it('accepts an explicit empty require, after the confirmation', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
      const {cmd, post} = withSite(false, ['--yes'])

      await expect(cmd.run()).resolves.toMatchObject({removed: ['guzzlehttp/guzzle', 'monolog/monolog']})
      expect(post).toHaveBeenCalledOnce()
    })

    it('does not count a library moved to require-dev on a local site', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3'}, 'require-dev': {'guzzlehttp/guzzle': '^7'}}))
      const {cmd, post} = withSite(false, [], 'local')

      await expect(cmd.run()).resolves.toMatchObject({removed: []})
      expect(post.mock.calls[0]?.[1]).toMatchObject({intent: {libraries: {'monolog/monolog': '^3'}, librariesDev: {'guzzlehttp/guzzle': '^7'}}})
    })
  })

  it('uses the exact collision and timeout messages', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
    const collision = make(false)
    collision.post.mockRejectedValue(
      new Error('rejected', {
        cause: {response: {body: JSON.stringify({collisions: [{slug: 'x'}], error: 'unmanaged_plugins_present'}), statusCode: 422}},
      }),
    )
    const timeout = make(false)
    timeout.post.mockRejectedValue(new Error('Request timed out after 600s.', {cause: {name: 'TimeoutError'}}))

    await expect(collision.cmd.run()).rejects.toThrow(/^Plugins or themes are installed outside Loopress\. Re-run with --force to take them over\.$/u)
    await expect(timeout.cmd.run()).rejects.toThrow(/^Request timed out after 600s\. The Composer run may still be in progress on the server\.$/u)
  })

  it('rethrows any other sync failure unchanged', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {}}))
    const {cmd, post} = make(false)
    post.mockRejectedValue(new Error('composer blew up'))

    await expect(cmd.run()).rejects.toThrow(/^composer blew up$/u)
  })

  it('warns when another plugin serves a library just installed, and still succeeds', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'guzzlehttp/guzzle': '^7.0'}}))
    const {cmd, get, logs} = make(false)
    const collision = {
      class: String.raw`GuzzleHttp\Client`,
      file: 'wp-content/plugins/other/vendor/guzzlehttp/guzzle/src/Client.php',
      owner: 'plugin "Other"',
      ownerVersion: null,
      package: 'guzzlehttp/guzzle',
      version: '7.9.2',
    }
    get.mockImplementation(async (path: string) =>
      path === 'loopress/v1/composer/diagnostics' ? {collisions: [collision, {package: 'malformed'}]} : {composerJson: '{"require":{}}'},
    )
    const warn = vi.spyOn(cmd, 'warn').mockImplementation((message) => message)

    const result = await cmd.run()

    expect(result).toMatchObject({collisions: [collision], status: 'success'})
    expect(warn).toHaveBeenCalledWith('A library is served by another copy on this site:')
    expect(logs.log).toHaveBeenCalledWith(
      String.raw`  guzzlehttp/guzzle 7.9.2: GuzzleHttp\Client is served by plugin "Other" (unknown version, wp-content/plugins/other/vendor/guzzlehttp/guzzle/src/Client.php), so your hooks and routes run that copy.`,
    )
    expect(cmd.deployments).toEqual(['success'])
  })

  it('says nothing about collisions when the diagnostics cannot be read', async () => {
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'guzzlehttp/guzzle': '^7.0'}}))
    const {cmd, get} = make(false)
    get.mockImplementation(async (path: string) => {
      if (path === 'loopress/v1/composer/diagnostics') throw new Error('Endpoint not found (404).')
      return {composerJson: '{"require":{}}'}
    })
    const warn = vi.spyOn(cmd, 'warn')

    const result = await cmd.run()

    expect(result).toMatchObject({collisions: [], status: 'success'})
    expect(warn).not.toHaveBeenCalled()
  })
})
