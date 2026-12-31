import {confirm, input, password as passwordPrompt, select} from '@inquirer/prompts'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {bootstrapLoopressFull} from '../../../src/adapters/wordpress/bootstrap-full-install.js'
import {getCapabilities, type SiteCapabilities} from '../../../src/adapters/wordpress/capabilities.js'
import {detectLoopressPlugins} from '../../../src/adapters/wordpress/plugin-detection.js'
import {fetchSiteTitle} from '../../../src/adapters/wordpress/site-title.js'
import {sweepTempAdmins} from '../../../src/adapters/wordpress/temp-admin.js'
import {authorizeWithBrowser} from '../../../src/adapters/wordpress/wp-authorize-flow.js'
import {WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {diagnoseWpSite} from '../../../src/adapters/wordpress/wp-site-diagnostic.js'
import Config from '../../../src/commands/project/config.js'
import Link from '../../../src/commands/project/link.js'
import {authManager} from '../../../src/config/auth.manager.js'
import {configManager} from '../../../src/config/project-config.manager.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv, makeListedProject} from '../../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
  input: vi.fn(),
  password: vi.fn(),
  select: vi.fn(),
}))

const linkProjects = vi.hoisted(() => vi.fn())
vi.mock('../../../src/commands/project/link.js', () => ({
  default: vi.fn().mockImplementation(function (this: {linkProjects: typeof linkProjects}) {
    this.linkProjects = linkProjects
  }),
}))
vi.mock('../../../src/adapters/wordpress/wp-authorize-flow.js', () => ({authorizeWithBrowser: vi.fn()}))
vi.mock('../../../src/adapters/wordpress/wp-site-diagnostic.js', () => ({diagnoseWpSite: vi.fn()}))
vi.mock('../../../src/adapters/wordpress/plugin-detection.js', () => ({detectLoopressPlugins: vi.fn()}))
vi.mock('../../../src/adapters/wordpress/capabilities.js', () => ({getCapabilities: vi.fn()}))
vi.mock('../../../src/adapters/wordpress/site-title.js', () => ({fetchSiteTitle: vi.fn()}))
vi.mock('../../../src/adapters/wordpress/bootstrap-full-install.js', () => ({bootstrapLoopressFull: vi.fn()}))
vi.mock('../../../src/adapters/wordpress/temp-admin.js', () => ({sweepTempAdmins: vi.fn()}))
const {spinnerLabels} = vi.hoisted(() => ({spinnerLabels: [] as string[]}))
vi.mock('../../../src/render/spinner.js', () => ({
  async withSpinner<T>(label: string, work: () => Promise<T>): Promise<T> {
    spinnerLabels.push(label)
    return work()
  },
}))

// Tests run without a TTY; default to interactive so the prompt-driven flows stay testable,
// and flip to false in the tests that cover the non-interactive policy.
const interactive = vi.hoisted(() => ({value: true}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({
  isInteractive: () => interactive.value,
}))

function make(): Config {
  return new Config([], fakeOclifConfig)
}

function siteReports(environmentType: string): void {
  vi.mocked(getCapabilities).mockResolvedValue({environmentType} as SiteCapabilities)
}

// What the prompts answer, whatever the order they are asked in: keyed by message, so that a test
// only states what it cares about.
type Answers = Partial<Record<'auth' | 'envName' | 'install' | 'project' | 'projectName' | 'type' | 'url' | 'which', string>>

function answer(answers: Answers = {}): void {
  const all: Answers = {auth: 'manual', projectName: 'mon site', url: 'https://example.com', ...answers}
  const pick = (message: string): string => {
    const key: keyof Answers | undefined = (
      {
        'Environment name': 'envName',
        'Environment type': 'type',
        'How do you want to authenticate?': 'auth',
        'Loopress is not active on this site. Install it now?': 'install',
        Project: 'project',
        'Project name': 'projectName',
        'WordPress URL': 'url',
      } as const
    )[message] ?? (message.startsWith('Several environments') ? 'which' : undefined)
    if (message === 'Username') return 'admin'
    const value = key && all[key]
    if (value === undefined) throw new Error(`unexpected prompt "${message}"`)
    return value
  }

  vi.mocked(input).mockImplementation(async ({message}: {message: string}) => pick(message))
  vi.mocked(select).mockImplementation(async ({message}: {message: string}) => pick(message))
  vi.mocked(passwordPrompt).mockResolvedValue('secret')
}

function setUpNewProject(answers: Answers = {}) {
  vi.spyOn(configManager, 'listProjects').mockReturnValue([])
  vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
  vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
  vi.spyOn(configManager, 'getProject').mockReturnValue(null)
  const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})
  answer(answers)
  return {setProject}
}

function setUpExistingProject(environments: Record<string, ReturnType<typeof makeEnv>>, answers: Answers = {}) {
  const project = makeListedProject('id-acme', 'acme', environments)
  vi.spyOn(configManager, 'listProjects').mockReturnValue([project])
  vi.spyOn(configManager, 'getProject').mockReturnValue(project)
  vi.spyOn(configManager, 'getEnvironment').mockImplementation((_id, name) => environments[name] ?? null)
  const setEnvironment = vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})
  answer({project: 'id-acme', ...answers})
  return {setEnvironment}
}

function callByMessage(prompt: unknown, message: string): Record<string, unknown> {
  const call = (prompt as {mock: {calls: unknown[][]}}).mock.calls.find((args) => (args[0] as {message?: string}).message === message)
  if (!call) throw new Error(`no call found with message "${message}"`)
  return call[0] as Record<string, unknown>
}

describe('project config', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    interactive.value = true
    // Default every pre-existing test to "already installed" so the bootstrap prompt/flow
    // introduced below doesn't inject an unexpected confirm() call into flows that don't care
    // about it; tests that do care override this per-case.
    vi.mocked(detectLoopressPlugins).mockResolvedValue({full: true})
    siteReports('production')
    vi.mocked(fetchSiteTitle).mockResolvedValue('My Site')
    vi.mocked(sweepTempAdmins).mockResolvedValue([])
    linkProjects.mockReset().mockResolvedValue(undefined)
    vi.spyOn(authManager, 'getAuth').mockReturnValue(null)
  })

  it('fails immediately with instructions in a non-interactive terminal', async () => {
    interactive.value = false

    const cmd = make()
    silenceLogs(cmd)

    await expect(cmd.run()).rejects.toThrow(/needs a terminal.*--env/u)
    expect(select).not.toHaveBeenCalled()
    expect(input).not.toHaveBeenCalled()
  })

  it('creates a brand new project when none exist yet', async () => {
    const {setProject} = setUpNewProject({projectName: '  mon site  '})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(setProject).toHaveBeenCalledWith('new-id', {
      addedAt: expect.any(String),
      environments: {
        production: {
          addedAt: expect.any(String),
          appPassword: 'admin:secret',
          name: 'production',
          type: 'production',
          url: 'https://example.com',
        },
      },
      name: 'mon site',
    })
    expect(configManager.createProjectId).toHaveBeenCalledWith('mon site')
    expect(log).toHaveBeenCalledWith('✓ "mon site/production" configured')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('a site that sets nothing reports "production"'))
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('lps project switch'))
  })

  it('takes the type from the site without asking, "development" being saved as "local"', async () => {
    const {setProject} = setUpNewProject()
    siteReports('development')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(select).not.toHaveBeenCalledWith(expect.objectContaining({message: 'Environment type'}))
    expect(input).not.toHaveBeenCalledWith(expect.objectContaining({message: 'Environment name'}))
    expect(getCapabilities).toHaveBeenCalledWith(expect.anything(), 'https://example.com', true)
    expect(setProject).toHaveBeenCalledWith('new-id', expect.objectContaining({environments: {local: expect.objectContaining({type: 'local'})}}))
  })

  it.each([
    ['the capabilities cannot be read', () => { vi.mocked(getCapabilities).mockRejectedValue(new Error('not active')) }],
    ['the site reports a type the CLI does not know', () => { siteReports('preprod'); }],
  ])('asks the type when %s', async (_case, arrange) => {
    const {setProject} = setUpNewProject({type: 'staging'})
    arrange()

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(select).toHaveBeenCalledWith({
      choices: [
        {name: 'local', value: 'local'},
        {name: 'staging', value: 'staging'},
        {name: 'production', value: 'production'},
      ],
      message: 'Environment type',
    })
    expect(setProject).toHaveBeenCalledWith('new-id', expect.objectContaining({environments: {staging: expect.objectContaining({type: 'staging'})}}))
  })

  it('adds a new environment to an existing project', async () => {
    const {setEnvironment} = setUpExistingProject({production: makeEnv('production')}, {url: 'https://staging.acme.com'})
    siteReports('staging')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(fetchSiteTitle).not.toHaveBeenCalled()
    expect(setEnvironment).toHaveBeenCalledWith('id-acme', 'staging', {
      addedAt: expect.any(String),
      appPassword: 'admin:secret',
      name: 'staging',
      type: 'staging',
      url: 'https://staging.acme.com',
    })
    expect(log).toHaveBeenCalledWith('✓ "acme/staging" configured')
  })

  it('updates the environment that has this URL, keeping its name and its Loopress link, and says its type changed', async () => {
    const {setEnvironment} = setUpExistingProject(
      {live: {...makeEnv('live'), apiEnvironmentId: 'api-env-1', type: 'staging', url: 'https://acme.com'}},
      {url: 'https://ACME.com/'},
    )

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(setEnvironment).toHaveBeenCalledWith('id-acme', 'live', expect.objectContaining({apiEnvironmentId: 'api-env-1', name: 'live', type: 'production'}))
    expect(log).toHaveBeenCalledWith('The type of "acme/live" changed from "staging" to "production".')
  })

  it('asks which environment to update when several have this URL', async () => {
    const at = (name: string) => ({...makeEnv(name), url: 'https://acme.com'})
    const {setEnvironment} = setUpExistingProject({one: at('one'), two: at('two')}, {url: 'https://acme.com', which: 'two'})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(setEnvironment).toHaveBeenCalledWith('id-acme', 'two', expect.objectContaining({name: 'two'}))
  })

  it('asks another name when the type is taken by another URL, and leaves that environment alone', async () => {
    const {setEnvironment} = setUpExistingProject(
      {production: {...makeEnv('production'), url: 'https://acme.com'}},
      {envName: '  preprod  ', url: 'https://preprod.acme.com'},
    )

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith(expect.stringContaining('"acme/production" is already https://acme.com. A site that sets no WP_ENVIRONMENT_TYPE reports "production".'))
    expect(setEnvironment).toHaveBeenCalledExactlyOnceWith('id-acme', 'preprod', expect.objectContaining({name: 'preprod', type: 'production'}))
    const {validate} = callByMessage(input, 'Environment name') as {validate: (value: string) => string | true}
    expect(validate(' '.repeat(3))).toBe('Name cannot be empty')
    expect(validate(' production ')).toBe('"production" already exists')
    expect(validate('preprod')).toBe(true)
  })

  it('says how to get a "local" environment when the one updated as local has another name', async () => {
    setUpExistingProject({production: {...makeEnv('production'), url: 'https://acme.ddev.site'}}, {url: 'https://acme.ddev.site'})
    vi.mocked(getCapabilities).mockResolvedValue({environmentType: 'local'} as SiteCapabilities)

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith(expect.stringContaining('remove "production" with `lps project rm`'))
  })

  it('offers the site title as the project name', async () => {
    setUpNewProject()

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(fetchSiteTitle).toHaveBeenCalledWith('https://example.com')
    expect(callByMessage(input, 'Project name')).toMatchObject({default: 'My Site'})
  })

  it('offers no project name when the site title cannot be read', async () => {
    setUpNewProject()
    vi.mocked(fetchSiteTitle).mockResolvedValue(undefined)

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(callByMessage(input, 'Project name').default).toBeUndefined()
  })

  it('rejects a duplicate (case-insensitive) or empty project name when creating a new project', async () => {
    setUpNewProject({project: '__new__', projectName: 'beta'})
    vi.spyOn(configManager, 'listProjects').mockReturnValue([makeListedProject('id-acme', '  Acme  ', {})])

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const {validate} = callByMessage(input, 'Project name') as {validate: (value: string) => string | true}
    expect(validate('')).toBe('Name cannot be empty')
    expect(validate(' '.repeat(3))).toBe('Name cannot be empty')
    expect(validate('acme')).toBe('A project named "acme" already exists')
    expect(validate('ACME')).toBe('A project named "ACME" already exists')
    expect(validate('beta')).toBe(true)
  })

  it('validates the WordPress URL, refusing plain HTTP to a public host before any request', async () => {
    setUpNewProject()

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const {validate} = callByMessage(input, 'WordPress URL') as {validate: (value: string) => string | true}
    expect(validate('not a url')).toBe('Invalid URL')
    expect(validate('ftp://example.com')).toBe('URL must start with http:// or https://')
    expect(validate('https://example.com')).toBe(true)
    expect(validate('http://example.com')).toMatch(/HTTPS/u)
    expect(validate('http://my-site.local')).toBe(true)
  })

  it('accepts an http:// local host whose site is "local"', async () => {
    const {setProject} = setUpNewProject({url: 'http://my-site.local'})
    siteReports('local')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(setProject).toHaveBeenCalledWith('new-id', expect.objectContaining({environments: {local: expect.objectContaining({url: 'http://my-site.local'})}}))
  })

  it('saves nothing for an http:// local host whose site is not "local"', async () => {
    const {setProject} = setUpNewProject({url: 'http://my-site.local'})

    const cmd = make()
    silenceLogs(cmd)

    await expect(cmd.run()).rejects.toThrow(/Use HTTPS.*Nothing was saved/u)
    expect(setProject).not.toHaveBeenCalled()
  })

  it('prompts for username and application password with the expected shape', async () => {
    setUpNewProject()

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const usernameCall = callByMessage(input, 'Username') as {validate: (value: string) => string | true}
    expect(usernameCall.validate(' '.repeat(3))).toBe('Username cannot be empty')
    expect(usernameCall.validate('admin')).toBe(true)

    expect(passwordPrompt).toHaveBeenCalledWith({mask: '*', message: 'Application password', validate: expect.any(Function)})
    const passwordCall = vi.mocked(passwordPrompt).mock.calls[0]?.[0] as {validate: (value: string) => string | true}
    expect(passwordCall.validate(' '.repeat(3))).toBe('Application password cannot be empty')
    expect(passwordCall.validate('secret')).toBe(true)
  })

  it('offers existing projects plus "Add a new project…" and selects the chosen one', async () => {
    const acme = makeListedProject('id-acme', 'acme', {})
    const beta = makeListedProject('id-beta', 'beta', {})
    vi.spyOn(configManager, 'listProjects').mockReturnValue([acme, beta])
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(beta)
    const setEnvironment = vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})
    answer({project: 'id-beta', url: 'https://beta.com'})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(select).toHaveBeenCalledWith({
      choices: [
        {name: 'acme', value: 'id-acme'},
        {name: 'beta', value: 'id-beta'},
        {name: 'Add a new project…', value: '__new__'},
      ],
      message: 'Project',
    })
    expect(setEnvironment).toHaveBeenCalledWith('id-beta', 'production', expect.anything())
    expect(log).toHaveBeenCalledWith('✓ "beta/production" configured')
  })

  it('prompts for the authentication mode with the expected options', async () => {
    setUpNewProject()

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(select).toHaveBeenCalledWith({
      choices: [
        {name: 'Authorize in my browser (recommended)', value: 'browser'},
        {name: 'Enter credentials manually', value: 'manual'},
      ],
      message: 'How do you want to authenticate?',
    })
  })

  it('authorizes via the browser and stores the resulting credentials as user:appPassword', async () => {
    const {setProject} = setUpNewProject({auth: 'browser'})
    vi.mocked(diagnoseWpSite).mockResolvedValueOnce({ok: true, wpUrl: 'https://example.com/wp'})
    vi.mocked(authorizeWithBrowser).mockImplementationOnce(async (_url, log) => {
      log('Open the authorization page')
      return {password: 'app-pass-1234', userLogin: 'admin'}
    })

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(diagnoseWpSite).toHaveBeenCalledWith('https://example.com')
    expect(authorizeWithBrowser).toHaveBeenCalledWith('https://example.com/wp', expect.any(Function))
    expect(log).toHaveBeenCalledWith('Open the authorization page')
    expect(input).not.toHaveBeenCalledWith(expect.objectContaining({message: 'Username'}))
    expect(passwordPrompt).not.toHaveBeenCalled()
    expect(setProject).toHaveBeenCalledWith(
      'new-id',
      expect.objectContaining({environments: {production: expect.objectContaining({appPassword: 'admin:app-pass-1234'})}}),
    )
  })

  it.each([
    [
      'the pre-flight diagnostic fails',
      'Could not reach the WordPress REST API.',
      () => {
        vi.mocked(diagnoseWpSite).mockResolvedValueOnce({ok: false, reason: 'Could not reach the WordPress REST API.'})
      },
    ],
    [
      'the browser authorization flow fails',
      'Authorization rejected in WordPress.',
      () => {
        vi.mocked(diagnoseWpSite).mockResolvedValueOnce({ok: true, wpUrl: 'https://example.com'})
        vi.mocked(authorizeWithBrowser).mockRejectedValueOnce(new Error('Authorization rejected in WordPress.'))
      },
    ],
  ])('falls back to manual credential entry when %s', async (_case, reason, arrange) => {
    const {setProject} = setUpNewProject({auth: 'browser'})
    arrange()

    const cmd = make()
    const {warn} = silenceLogs(cmd)
    await cmd.run()

    expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Falling back to manual credential entry.'))
    expect(setProject).toHaveBeenCalledWith(
      'new-id',
      expect.objectContaining({environments: {production: expect.objectContaining({appPassword: 'admin:secret'})}}),
    )
  })

  describe('Loopress plugin install', () => {
    const INSTALL = 'Loopress is not active on this site. Install it now?'

    beforeEach(() => {
      spinnerLabels.length = 0
      vi.mocked(detectLoopressPlugins).mockResolvedValue({full: false})
      vi.spyOn(WpClient.prototype, 'get').mockResolvedValue({})
    })

    it('offers Full by default and installs it, under its spinner, before reading the type', async () => {
      setUpNewProject({install: 'full'})
      vi.mocked(bootstrapLoopressFull).mockImplementation(async (_wp, _url, log) => {
        expect(getCapabilities).not.toHaveBeenCalled()
        log('Installing the plugin')
      })

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(callByMessage(select, INSTALL)).toMatchObject({default: 'full'})
      expect(bootstrapLoopressFull).toHaveBeenCalledWith(expect.anything(), 'https://example.com', expect.any(Function))
      expect(spinnerLabels).toContain('Installing Loopress Full')
      expect(log).toHaveBeenCalledWith('Installing the plugin')
    })

    it('installs Light through the REST API, without a temporary admin', async () => {
      setUpNewProject({install: 'light'})
      const post = vi.spyOn(WpClient.prototype, 'post').mockResolvedValue({})

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(post).toHaveBeenCalledWith('wp/v2/plugins', {slug: 'loopress-light', status: 'active'})
      expect(bootstrapLoopressFull).not.toHaveBeenCalled()
    })

    it('activates a Light already installed but inactive', async () => {
      setUpNewProject({install: 'light'})
      vi.mocked(detectLoopressPlugins).mockResolvedValue({full: false, light: {active: false, file: 'loopress-light/loopress.php'}})
      const put = vi.spyOn(WpClient.prototype, 'put').mockResolvedValue({})
      const post = vi.spyOn(WpClient.prototype, 'post').mockResolvedValue({})

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(put).toHaveBeenCalledWith('wp/v2/plugins/loopress-light/loopress', {status: 'active'})
      expect(post).not.toHaveBeenCalled()
    })

    it('installs nothing when declined, then asks the type', async () => {
      setUpNewProject({install: 'none', type: 'staging'})
      vi.mocked(getCapabilities).mockRejectedValue(new Error('not active'))
      const post = vi.spyOn(WpClient.prototype, 'post')

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(bootstrapLoopressFull).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
      expect(select).toHaveBeenCalledWith(expect.objectContaining({message: 'Environment type'}))
    })

    it('asks nothing when Light is active, and says what Full adds', async () => {
      setUpNewProject()
      vi.mocked(detectLoopressPlugins).mockResolvedValue({full: false, light: {active: true, file: 'loopress-light/loopress.php'}})

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(select).not.toHaveBeenCalledWith(expect.objectContaining({message: INSTALL}))
      expect(log).toHaveBeenCalledWith('Loopress Light is active on this site: Loopress Full adds code and Composer.')
    })

    it.each([
      ['Full is already active', () => vi.mocked(detectLoopressPlugins).mockResolvedValue({full: true})],
      ['the detection fails', () => vi.mocked(detectLoopressPlugins).mockRejectedValue(new Error('network hiccup'))],
    ])('asks nothing when %s', async (_case, arrange) => {
      setUpNewProject()
      arrange()

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(select).not.toHaveBeenCalledWith(expect.objectContaining({message: INSTALL}))
      expect(bootstrapLoopressFull).not.toHaveBeenCalled()
    })

    it.each([
      ['full', 'Could not install Loopress Full automatically.'],
      ['light', 'Could not install Loopress Light: DISALLOW_FILE_MODS'],
    ])('warns and carries on when the %s install fails', async (install, warning) => {
      const {setProject} = setUpNewProject({install})
      vi.mocked(bootstrapLoopressFull).mockRejectedValue(new Error('Could not install Loopress Full automatically.'))
      vi.spyOn(WpClient.prototype, 'post').mockRejectedValue(new Error('DISALLOW_FILE_MODS'))

      const cmd = make()
      const {warn} = silenceLogs(cmd)
      await cmd.run()

      expect(warn).toHaveBeenCalledWith(warning)
      expect(setProject).toHaveBeenCalled()
    })
  })

  describe('leftover temporary admin sweep', () => {
    it('removes leftovers even when Loopress Full is already active, and names them', async () => {
      setUpNewProject()
      vi.mocked(sweepTempAdmins).mockResolvedValue(['lps-temp-abc', 'lps-temp-def'])

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(sweepTempAdmins).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledWith('✓ Removed 2 leftover temporary admin accounts: lps-temp-abc, lps-temp-def')
    })

    it('stays silent when there is nothing to remove', async () => {
      setUpNewProject()

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(log).not.toHaveBeenCalledWith(expect.stringContaining('leftover temporary admin'))
    })

    it('warns and still offers the install when the sweep fails', async () => {
      setUpNewProject()
      vi.mocked(sweepTempAdmins).mockRejectedValue(new Error('Failed to remove the temporary admin account "lps-temp-abc"'))
      vi.mocked(detectLoopressPlugins).mockResolvedValue({full: false})
      vi.spyOn(WpClient.prototype, 'get').mockResolvedValue({})
      answer({install: 'full'})

      const cmd = make()
      const {warn} = silenceLogs(cmd)
      await expect(cmd.run()).resolves.toBeUndefined()

      expect(warn).toHaveBeenCalledWith('Failed to remove the temporary admin account "lps-temp-abc"')
      expect(bootstrapLoopressFull).toHaveBeenCalled()
    })
  })

  describe('linking to the Loopress account', () => {
    const LINK = 'Link it on Loopress?'
    const loggedIn = {email: 'a@b.com', savedAt: '2024-01-01', token: 'jwt'}

    it('offers to link a project and environment not linked yet, and links only that project', async () => {
      setUpNewProject()
      vi.spyOn(authManager, 'getAuth').mockReturnValue(loggedIn)
      vi.mocked(confirm).mockResolvedValueOnce(true)

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(callByMessage(confirm, LINK)).toMatchObject({default: true})
      expect(Link).toHaveBeenCalled()
      expect(linkProjects).toHaveBeenCalledWith('new-id')
    })

    it('does not link when declined', async () => {
      setUpNewProject()
      vi.spyOn(authManager, 'getAuth').mockReturnValue(loggedIn)
      vi.mocked(confirm).mockResolvedValueOnce(false)

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(linkProjects).not.toHaveBeenCalled()
    })

    it('does not ask when logged out', async () => {
      setUpNewProject()

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(confirm).not.toHaveBeenCalledWith(expect.objectContaining({message: LINK}))
      expect(linkProjects).not.toHaveBeenCalled()
    })

    it('does not ask when the project and environment are already linked', async () => {
      setUpNewProject()
      vi.spyOn(authManager, 'getAuth').mockReturnValue(loggedIn)
      vi.spyOn(configManager, 'getProject').mockReturnValue({addedAt: 'x', apiProjectId: 'p1', environments: {}, name: 'mon site'})
      vi.spyOn(configManager, 'getEnvironment').mockReturnValueOnce(null).mockReturnValue({addedAt: 'x', apiEnvironmentId: 'e1', name: 'production', type: 'production', url: 'https://example.com'})

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(confirm).not.toHaveBeenCalledWith(expect.objectContaining({message: LINK}))
    })
  })
  describe('linking failures', () => {
    const loggedIn = {email: 'a@b.com', savedAt: '2024-01-01', token: 'jwt'}

    it('offers to link an environment whose project alone is linked, and warns when the link fails', async () => {
      setUpNewProject()
      vi.spyOn(authManager, 'getAuth').mockReturnValue(loggedIn)
      vi.spyOn(configManager, 'getProject').mockReturnValue({addedAt: 'x', apiProjectId: 'p1', environments: {}, name: 'mon site'})
      vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})
      vi.mocked(confirm).mockResolvedValueOnce(true)
      linkProjects.mockRejectedValue(new Error('API down'))

      const cmd = make()
      const {warn} = silenceLogs(cmd)
      await cmd.run()

      expect(confirm).toHaveBeenCalledWith({default: true, message: 'Link it on Loopress?'})
      expect(warn).toHaveBeenCalledWith('API down')
      expect(process.exitCode).toBe(1)
      process.exitCode = undefined
    })
  })
})
