import {beforeEach, describe, expect, it, vi} from 'vitest'

import {diagnoseWpSite} from '../../src/adapters/wordpress/wp-site-diagnostic.js'
import Doctor from '../../src/commands/doctor.js'
import {configManager} from '../../src/config/project-config.manager.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {makeCapabilities, makeLightCapabilities, stubCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv, makeListedProject, withoutToken} from '../helpers/project-fixtures.js'

vi.mock('../../src/adapters/wordpress/wp-site-diagnostic.js', () => ({diagnoseWpSite: vi.fn()}))

class TestDoctor extends Doctor {
  setup(siteConfig: EnvironmentConfig) {
    this.siteConfig = siteConfig
    this.localConfig = {}
  }
}

function make(siteConfig: EnvironmentConfig = makeEnv('production', 'https://acme.com')) {
  const cmd = new TestDoctor([], fakeOclifConfig)
  cmd.setup(siteConfig)
  const logs = silenceLogs(cmd)
  const get = vi.fn<(path: string) => Promise<unknown>>()
  // The leftover temp admin listing (the only getAll caller) gets its own mock, so the generic
  // `get` stubs below don't have to return an array for it; tests about leftovers override it.
  const users = vi.fn().mockResolvedValue([])
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, getAll: users}
  stubCapabilities(cmd)
  return {cmd, get, logs, users}
}

describe('doctor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.exitCode = undefined
    vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(makeListedProject('id-acme', 'acme', {}, true))
    vi.mocked(diagnoseWpSite).mockResolvedValue({ok: true, wpUrl: 'https://example.com'})
  })

  it('reports the targeted project, environment and URL', async () => {
    const {cmd, get, logs} = make()
    get.mockResolvedValue({'current_version': '2026.7.1'})

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('Project:      acme')
    expect(logs.log).toHaveBeenCalledWith('Environment:  production')
    expect(logs.log).toHaveBeenCalledWith('URL:          https://acme.com')
  })

  it('passes all checks and reports what the site can do', async () => {
    const {cmd, get, logs} = make()
    get.mockResolvedValue({'current_version': '2026.7.1'})

    const result = await cmd.run()

    expect(diagnoseWpSite).toHaveBeenCalledWith('https://acme.com', {browserAuth: false})
    expect(logs.log).toHaveBeenCalledWith('✓ WordPress REST API reachable')
    expect(logs.log).toHaveBeenCalledWith('✓ Loopress plugin installed (loopress/v1 endpoints)')
    expect(logs.log).toHaveBeenCalledWith('✓ Credentials accepted (authenticated request)')
    expect(logs.log).toHaveBeenCalledWith('✓ Plugin recent enough for this CLI (loopress/v1/capabilities)')
    expect(logs.log).toHaveBeenCalledWith('- Plugin: Loopress Full 2026.10.0, environment type "local"')
    expect(logs.log).toHaveBeenCalledWith('- Integrations: ACF active, forms active, snippets active')
    expect(logs.log).toHaveBeenCalledWith('- Theme: twentytwentyfive (block theme)')
    expect(logs.log).toHaveBeenCalledWith('- Loopress child theme: twentytwentyfive-loopress, not pushed yet')
    expect(logs.log).toHaveBeenCalledWith('All checks passed.')
    expect(result).toMatchObject({capabilities: makeCapabilities(), ok: true, pluginVersion: '2026.10.0'})
    expect(process.exitCode).toBeUndefined()
  })

  it('says that a multisite network is not supported, only on a network', async () => {
    const network = make()
    stubCapabilities(network.cmd, makeCapabilities({multisite: true}))
    await network.cmd.run()
    expect(network.logs.log).toHaveBeenCalledWith(expect.stringContaining('- Multisite network: not supported.'))

    const single = make()
    stubCapabilities(single.cmd, makeCapabilities({multisite: false}))
    await single.cmd.run()
    expect(single.logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Multisite'))
  })

  it('fails fast with a non-zero exit when the site is unreachable', async () => {
    vi.mocked(diagnoseWpSite).mockResolvedValue({ok: false, reason: 'Could not reach the WordPress REST API.'})
    const {cmd, get, logs} = make()

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(logs.log).toHaveBeenCalledWith('✗ WordPress REST API reachable')
    expect(logs.log).toHaveBeenCalledWith('  Could not reach the WordPress REST API.')
    expect(get).not.toHaveBeenCalled()
  })

  it('fails without credentials and skips the authenticated checks', async () => {
    const {cmd, get, logs} = make(withoutToken(makeEnv('production', 'https://acme.com')))

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(logs.log).toHaveBeenCalledWith('✗ Credentials configured')
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('lps project config'))
    expect(get).not.toHaveBeenCalled()
  })

  it('reports a missing plugin with the cause and keeps running the other checks', async () => {
    const {cmd, get, logs} = make()
    get.mockImplementation(async (path: string) => {
      if (path === 'loopress/v1') {
        throw new Error('Endpoint not found (404). Is the required plugin installed and up to date on the site?')
      }

      return {'current_version': '2026.7.1'}
    })

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(logs.log).toHaveBeenCalledWith('✗ Loopress plugin installed (loopress/v1 endpoints)')
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Is the required plugin installed'))
    expect(logs.log).toHaveBeenCalledWith('✓ Credentials accepted (authenticated request)')
    // It would only repeat the same 404.
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Plugin recent enough'))
  })

  it('reports rejected credentials with the corrective action', async () => {
    const {cmd, get, logs, users} = make()
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/users/me') {
        throw new Error('Authentication failed (401). Check your credentials with `lps project config`.')
      }

      return {}
    })

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(logs.log).toHaveBeenCalledWith('✗ Credentials accepted (authenticated request)')
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('lps project config'))
    expect(users).not.toHaveBeenCalled()
  })

  it('tells disabled Application Passwords apart from bad credentials', async () => {
    const {cmd, get, logs} = make()
    const body = JSON.stringify({code: 'application_passwords_disabled_for_user', message: 'Application passwords are not available for your account.'})
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/users/me') throw new Error('boom', {cause: {response: {body, statusCode: 403}}})
      return {}
    })

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(logs.log).toHaveBeenCalledWith('✗ Credentials accepted (authenticated request)')
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Application Passwords are disabled for this account'))
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('lps project config'))
  })

  it('keeps the generic message for incorrect_password', async () => {
    const {cmd, get, logs} = make()
    const body = JSON.stringify({code: 'incorrect_password'})
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/users/me') throw new Error('Authentication failed (401). Check your credentials with `lps project config`.', {cause: {response: {body, statusCode: 401}}})
      return {}
    })

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('lps project config'))
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Application Passwords are disabled'))
  })

  it('fails a plugin too old to report its capabilities', async () => {
    const {cmd, get, logs} = make()
    get.mockResolvedValue({})
    ;(cmd as unknown as {capabilities: () => Promise<unknown>}).capabilities = async () => {
      throw new Error('The Loopress plugin on production is too old for this CLI. Update it, then try again.')
    }

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(logs.log).toHaveBeenCalledWith('✗ Plugin recent enough for this CLI (loopress/v1/capabilities)')
    expect(logs.log).toHaveBeenCalledWith('  The Loopress plugin on production is too old for this CLI. Update it, then try again.')
  })

  it('reports a Light site, its missing integrations and a classic theme', async () => {
    const {cmd, get, logs} = make()
    get.mockResolvedValue({})
    stubCapabilities(
      cmd,
      makeCapabilities({
        edition: 'light',
        integrations: {acf: false, form: false, snippets: undefined},
        theme: {active: 'astra', child: undefined, isBlock: false, template: 'astra'},
      }),
    )

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('- Plugin: Loopress Light 2026.10.0, environment type "local"')
    expect(logs.log).toHaveBeenCalledWith('- Integrations: ACF none, forms none, snippets needs Loopress Full')
    expect(logs.log).toHaveBeenCalledWith('- Theme: astra (classic theme)')
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Loopress child theme'))
  })

  it('passes the leftover check when no temp admin remains', async () => {
    const {cmd, get, logs, users} = make()
    get.mockResolvedValue({'current_version': '2026.7.1'})

    await cmd.run()

    expect(users).toHaveBeenCalledWith('wp/v2/users?context=edit&search=lps-temp-')
    expect(logs.log).toHaveBeenCalledWith('✓ No leftover temporary admin accounts')
  })

  it('fails, naming each account, when a temp admin was left behind, ignoring look-alikes', async () => {
    const {cmd, get, logs, users} = make()
    get.mockResolvedValue({'current_version': '2026.7.1'})
    users.mockResolvedValue([
      {email: 'lps-temp-abc@lps-temp.invalid', id: 7, username: 'lps-temp-abc'},
      // Same prefix but a real mailbox: a human account, not ours.
      {email: 'jane@acme.com', id: 8, username: 'lps-temp-jane'},
    ])

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(logs.log).toHaveBeenCalledWith('✗ No leftover temporary admin accounts')
    expect(logs.log).toHaveBeenCalledWith(expect.stringMatching(/^ {2}Found lps-temp-abc, left by/u))
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('lps-temp-jane'))
  })

  it('fails the leftover check when a firewall, not WordPress, answers 403', async () => {
    const {cmd, get, logs, users} = make()
    get.mockResolvedValue({'current_version': '2026.7.1'})
    users.mockRejectedValue(new Error('Request blocked (403): a firewall or security plugin (ModSecurity, Imunify360, Wordfence) probably blocked the request.', {cause: {response: {body: '<html>Forbidden</html>', statusCode: 403}}}))

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(logs.log).toHaveBeenCalledWith('✗ No leftover temporary admin accounts')
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('ModSecurity, Imunify360, Wordfence'))
  })

  it('reports the leftover check as not run, not failed, when the credentials cannot list users', async () => {
    const {cmd, get, logs, users} = make()
    get.mockResolvedValue({'current_version': '2026.7.1'})
    users.mockRejectedValue(new Error('Request refused (403).', {cause: {response: {body: '{"code":"rest_forbidden","message":"x"}', statusCode: 403}}}))

    const result = await cmd.run()

    expect(result.ok).toBe(true)
    expect(logs.log).toHaveBeenCalledWith('- Leftover temporary admin accounts: not checked, these credentials cannot list users.')
  })

  it('fails the leftover check on any other lookup error', async () => {
    const {cmd, get, logs, users} = make()
    get.mockResolvedValue({'current_version': '2026.7.1'})
    users.mockRejectedValue(new Error('Request failed (500).', {cause: {response: {statusCode: 500}}}))

    const result = await cmd.run()

    expect(result.ok).toBe(false)
    expect(logs.log).toHaveBeenCalledWith('✗ No leftover temporary admin accounts')
    expect(logs.log).toHaveBeenCalledWith('  Request failed (500).')
  })

  describe('hook errors', () => {
    function withHookFiles(get: ReturnType<typeof vi.fn<(path: string) => Promise<unknown>>>, hookFiles: () => Promise<unknown>) {
      get.mockImplementation(async (path) => (path === 'loopress/v1/hook-files' ? hookFiles() : {'current_version': '2026.7.1'}))
    }

    it('passes when every hook loads and runs cleanly', async () => {
      const {cmd, get, logs} = make()
      withHookFiles(get, async () => [{filename: 'hello'}])

      await cmd.run()

      expect(logs.log).toHaveBeenCalledWith('✓ Hooks load and run without errors')
    })

    it('fails, naming the file, method and message, when a hook threw while running', async () => {
      const {cmd, get, logs} = make()
      withHookFiles(get, async () => [
        {filename: 'caps', runtimeError: {at: '2026-10-12T10:00:00+00:00', message: 'boom', method: 'grant', type: 'filter'}},
        {error: 'expected exactly one class declaration, found none', filename: 'broken'},
      ])

      const result = await cmd.run()

      expect(result.ok).toBe(false)
      expect(logs.log).toHaveBeenCalledWith('✗ Hooks load and run without errors')
      expect(logs.log).toHaveBeenCalledWith(
        '  hooks/caps.php: grant() threw while running as a filter, last at 2026-10-12T10:00:00+00:00: boom\n' +
          '  hooks/broken.php: expected exactly one class declaration, found none',
      )
    })

    it('skips the check on Loopress Light, which has no hooks', async () => {
      const {cmd, get, logs} = make()
      withHookFiles(get, async () => {
        throw new Error('Endpoint not found (404).', {cause: {response: {statusCode: 404}}})
      })

      const result = await cmd.run()

      expect(result.ok).toBe(true)
      expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Hooks load and run'))
    })
  })

  describe('library collisions', () => {
    const collision = {
      class: String.raw`GuzzleHttp\Client`,
      file: 'wp-content/plugins/other/vendor/guzzlehttp/guzzle/src/Client.php',
      owner: 'plugin "Other"',
      ownerVersion: '6.5.8',
      package: 'guzzlehttp/guzzle',
      version: '7.9.2',
    }

    it('warns, naming the plugin and both versions, without failing the run', async () => {
      const {cmd, get, logs} = make()
      get.mockImplementation(async (path) => (path === 'loopress/v1/composer/diagnostics' ? {collisions: [collision], issues: []} : {}))

      const result = await cmd.run()

      expect(result.ok).toBe(true)
      expect(process.exitCode).toBeUndefined()
      expect(logs.log).toHaveBeenCalledWith('! Composer libraries served by their own copy')
      expect(logs.log).toHaveBeenCalledWith(
        expect.stringContaining(String.raw`guzzlehttp/guzzle 7.9.2: GuzzleHttp\Client is served by plugin "Other" (6.5.8, wp-content/plugins/other/vendor/guzzlehttp/guzzle/src/Client.php)`),
      )
      expect(result.checks).toContainEqual(expect.objectContaining({ok: true, title: 'Composer libraries served by their own copy', warning: true}))
    })

    it('reports the check as not run, not passed, when the plugin does not report collisions', async () => {
      const {cmd, get, logs} = make()
      get.mockImplementation(async (path) => {
        if (path === 'loopress/v1/composer/diagnostics') throw new Error('Internal Server Error (500).')
        return {}
      })

      const result = await cmd.run()

      expect(result.ok).toBe(true)
      expect(logs.log).toHaveBeenCalledWith(
        '- Composer library collisions: not checked, the plugin did not report them (update it, or the diagnostics endpoint failed).',
      )
      expect(result.checks.map((check) => check.title)).not.toContain('Composer libraries served by their own copy')
    })

    it('passes when no library is shadowed, and skips the check on Loopress Light', async () => {
      const full = make()
      full.get.mockResolvedValue({collisions: []})
      await full.cmd.run()
      expect(full.logs.log).toHaveBeenCalledWith('✓ Composer libraries served by their own copy')

      const light = make()
      stubCapabilities(light.cmd, makeLightCapabilities())
      light.get.mockResolvedValue({})
      await light.cmd.run()
      expect(light.get).not.toHaveBeenCalledWith('loopress/v1/composer/diagnostics')
    })
  })

  describe('full report', () => {
    const lines = (logs: ReturnType<typeof silenceLogs>) => logs.log.mock.calls.map((call) => call[0])

    it('prints the header, the credentials failure and the summary, and returns the failed check', async () => {
      const {cmd, logs} = make(withoutToken(makeEnv('production', 'https://acme.com')))

      const result = await cmd.run()

      expect(lines(logs)).toEqual([
        'Project:      acme',
        'Environment:  production',
        'URL:          https://acme.com',
        '',
        '✓ WordPress REST API reachable',
        '✗ Credentials configured',
        '  No credentials stored for https://acme.com. Run `lps project config` to add them.',
        '- Remaining checks skipped without credentials.',
        '',
        '1 check failed.',
      ])
      expect(result).toEqual({
        capabilities: undefined,
        checks: [
          {ok: true, title: 'WordPress REST API reachable'},
          {message: 'No credentials stored for https://acme.com. Run `lps project config` to add them.', ok: false, title: 'Credentials configured'},
        ],
        environment: 'production',
        ok: false,
        pluginVersion: undefined,
        project: 'acme',
        url: 'https://acme.com',
      })
    })

    it('says the remaining checks were skipped while the site is unreachable, for a project it cannot find', async () => {
      vi.mocked(configManager.getCurrentProject).mockReturnValue(null)
      vi.mocked(diagnoseWpSite).mockResolvedValue({ok: false, reason: 'Could not reach the WordPress REST API.'})
      const {cmd, logs} = make()

      const result = await cmd.run()

      expect(lines(logs)).toEqual([
        'Project:      (unknown)',
        'Environment:  production',
        'URL:          https://acme.com',
        '',
        '✗ WordPress REST API reachable',
        '  Could not reach the WordPress REST API.',
        '- Remaining checks skipped while the site is unreachable.',
        '',
        '1 check failed.',
      ])
      expect(result.project).toBe('(unknown)')
      expect(result.checks).toEqual([{message: 'Could not reach the WordPress REST API.', ok: false, title: 'WordPress REST API reachable'}])
    })

    it('names the project of loopress.json, not the current one', async () => {
      vi.spyOn(configManager, 'getProject').mockReturnValue(makeListedProject('id-other', 'other', {}, false))
      const {cmd, logs} = make(withoutToken(makeEnv('production', 'https://acme.com')))
      ;(cmd as unknown as {localConfig: {projectId: string}}).localConfig = {projectId: 'id-other'}

      await cmd.run()

      expect(configManager.getProject).toHaveBeenCalledWith('id-other')
      expect(logs.log).toHaveBeenCalledWith('Project:      other')
    })

    it('prints nothing under --json', async () => {
      const {cmd, logs} = make(withoutToken(makeEnv('production', 'https://acme.com')))
      vi.spyOn(cmd, 'jsonEnabled').mockReturnValue(true)

      const result = await cmd.run()

      expect(logs.log).not.toHaveBeenCalled()
      expect(result.ok).toBe(false)
    })

    it.each([
      [{active: true, exists: true}, 'active'],
      [{active: false, exists: true}, 'not active, `lps theme activate`'],
    ])('reports the child theme state (%j)', async (child, state) => {
      const {cmd, get, logs} = make()
      stubCapabilities(cmd, makeCapabilities({theme: {active: 'twentytwentyfive', child: {...child, stylesheet: 'twentytwentyfive-loopress'}, isBlock: true}}))
      get.mockResolvedValue({})

      await cmd.run()

      expect(logs.log).toHaveBeenCalledWith(`- Loopress child theme: twentytwentyfive-loopress, ${state}`)
    })

    it('fails on a child theme whose parent is not installed, naming it', async () => {
      const {cmd, get} = make()
      stubCapabilities(cmd, makeCapabilities({theme: {active: 'acme-child', isBlock: false, parentMissing: true, template: 'storefront'}}))
      get.mockResolvedValue({})

      const result = await cmd.run()

      expect(result.ok).toBe(false)
      expect(result.checks).toContainEqual({
        message: 'The active theme "acme-child" is a child of "storefront", which is not installed: visitors get a blank page. Install "storefront" again.',
        ok: false,
        title: 'Parent theme installed',
      })
    })

    it('records a passing check with no message, and a failing one with its message', async () => {
      const {cmd, get} = make()
      get.mockImplementation(async (path) => {
        if (path === 'loopress/v1/hook-files') throw new Error('Request failed (500).')
        return path === 'loopress/v1/composer/diagnostics' ? {collisions: []} : {}
      })

      const result = await cmd.run()

      expect(result.checks).toEqual([
        {ok: true, title: 'WordPress REST API reachable'},
        {ok: true, title: 'Loopress plugin installed (loopress/v1 endpoints)'},
        {ok: true, title: 'Credentials accepted (authenticated request)'},
        {ok: true, title: 'Plugin recent enough for this CLI (loopress/v1/capabilities)'},
        {ok: true, title: 'No leftover temporary admin accounts'},
        {message: 'Request failed (500).', ok: false, title: 'Hooks load and run without errors'},
        {ok: true, title: 'Composer libraries served by their own copy'},
      ])
    })

    it('passes the hook check when the plugin answers something other than a list', async () => {
      const {cmd, get, logs} = make()
      get.mockImplementation(async (path) => (path === 'loopress/v1/hook-files' ? {unexpected: true} : {}))

      await cmd.run()

      expect(logs.log).toHaveBeenCalledWith('✓ Hooks load and run without errors')
    })

    it('names every leftover temp admin, comma separated', async () => {
      const {cmd, get, logs, users} = make()
      get.mockResolvedValue({})
      users.mockResolvedValue([
        {email: 'lps-temp-a@lps-temp.invalid', id: 7, username: 'lps-temp-a'},
        {email: 'lps-temp-b@lps-temp.invalid', id: 8, username: 'lps-temp-b'},
      ])

      await cmd.run()

      expect(logs.log).toHaveBeenCalledWith(
        '  Found lps-temp-a, lps-temp-b, left by an interrupted Loopress Full install. Re-run `lps project config` to remove them, or delete them in wp-admin > Users.',
      )
    })

    it('lists every shadowed library, then the hint, one per line', async () => {
      const collision = {class: String.raw`A\B`, file: 'f.php', owner: 'plugin "Other"', ownerVersion: '1.0.0', package: 'a/b', version: '2.0.0'}
      const {cmd, get} = make()
      get.mockImplementation(async (path) => (path === 'loopress/v1/composer/diagnostics' ? {collisions: [collision, {...collision, package: 'c/d'}], issues: []} : {}))

      const result = await cmd.run()

      const warning = result.checks.find((check) => check.warning)
      expect(warning?.message?.split('\n  ')).toHaveLength(3)
      expect(warning?.message).toMatch(/^a\/b 2\.0\.0: .+\n {2}c\/d 2\.0\.0: .+\n {2}\S/u)
    })
  })
})
