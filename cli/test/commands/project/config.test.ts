import {confirm, input, password as passwordPrompt, select} from '@inquirer/prompts'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {bootstrapLoopressFull} from '../../../src/adapters/wordpress/bootstrap-full-install.js'
import {isLoopressFullActive} from '../../../src/adapters/wordpress/plugin-detection.js'
import {sweepTempAdmins} from '../../../src/adapters/wordpress/temp-admin.js'
import {authorizeWithBrowser} from '../../../src/adapters/wordpress/wp-authorize-flow.js'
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
vi.mock('../../../src/adapters/wordpress/plugin-detection.js', () => ({isLoopressFullActive: vi.fn()}))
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

function setUpNewProject(): void {
  vi.spyOn(configManager, 'listProjects').mockReturnValue([])
  vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
  vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
  vi.spyOn(configManager, 'getProject').mockReturnValue(null)
  vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

  vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('manual')
  vi.mocked(input)
    .mockResolvedValueOnce('mon site')
    .mockResolvedValueOnce('production')
    .mockResolvedValueOnce('https://example.com')
    .mockResolvedValueOnce('admin')
  vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')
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
    vi.mocked(isLoopressFullActive).mockResolvedValue(true)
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
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    const createProjectId = vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(input)
      .mockResolvedValueOnce('  mon site  ') // project name (untrimmed)
      .mockResolvedValueOnce('production') // environment name
      .mockResolvedValueOnce('https://example.com') // url
      .mockResolvedValueOnce('admin') // username
    vi.mocked(select)
      .mockResolvedValueOnce('production') // environment choice
      .mockResolvedValueOnce('manual') // auth mode choice
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(setProject).toHaveBeenCalledWith('new-id', {
      addedAt: expect.any(String),
      environments: {
        production: {
          addedAt: expect.any(String),
          name: 'production',
          appPassword: 'admin:secret',
          type: 'production',
          url: 'https://example.com',
        },
      },
      name: 'mon site',
    })
    expect(createProjectId).toHaveBeenCalledWith('mon site')
    expect(log).toHaveBeenCalledWith('✓ "mon site/production" configured')
  })

  it('adds a new environment to an existing project without a confirmation prompt', async () => {
    const existingProject = makeListedProject('id-acme', 'acme', {production: makeEnv('production')})
    vi.spyOn(configManager, 'listProjects').mockReturnValue([existingProject])
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(existingProject)
    const setEnvironment = vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('id-acme').mockResolvedValueOnce('staging').mockResolvedValueOnce('manual')
    vi.mocked(input).mockResolvedValueOnce('staging').mockResolvedValueOnce('https://staging.acme.com').mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(setEnvironment).toHaveBeenCalledWith('id-acme', 'staging', {
      addedAt: expect.any(String),
      name: 'staging',
      appPassword: 'admin:secret',
      type: 'staging',
      url: 'https://staging.acme.com',
    })
    expect(log).toHaveBeenCalledWith('✓ "acme/staging" configured')
  })

  it('aborts without writing when the user declines to overwrite an existing environment', async () => {
    const existingProject = makeListedProject('id-acme', 'acme', {production: makeEnv('production')})
    vi.spyOn(configManager, 'listProjects').mockReturnValue([existingProject])
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(makeEnv('production'))
    const setEnvironment = vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})
    const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('id-acme').mockResolvedValueOnce('production')
    vi.mocked(input).mockResolvedValueOnce('production')
    vi.mocked(confirm).mockResolvedValueOnce(false)

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith('Aborted.')
    expect(input).toHaveBeenCalledOnce() // the name, nothing about the site
    expect(setEnvironment).not.toHaveBeenCalled()
    expect(setProject).not.toHaveBeenCalled()
  })

  it('overwrites an existing environment when the user confirms', async () => {
    const existingProject = makeListedProject('id-acme', 'acme', {production: makeEnv('production')})
    vi.spyOn(configManager, 'listProjects').mockReturnValue([existingProject])
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(makeEnv('production'))
    vi.spyOn(configManager, 'getProject').mockReturnValue(existingProject)
    const setEnvironment = vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})

    vi.mocked(select)
      .mockResolvedValueOnce('id-acme')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('manual')
    vi.mocked(confirm).mockResolvedValueOnce(true)
    vi.mocked(input).mockResolvedValueOnce('production').mockResolvedValueOnce('https://new-url.acme.com').mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(setEnvironment).toHaveBeenCalledWith(
      'id-acme',
      'production',
      expect.objectContaining({url: 'https://new-url.acme.com'}),
    )
  })

  it('lets the name differ from the type', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('staging').mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('qa')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith('✓ "mon site/qa" configured')
  })

  it('rejects a duplicate (case-insensitive) or empty project name when creating a new project', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([makeListedProject('id-acme', '  Acme  ', {})])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select)
      .mockResolvedValueOnce(('__new__'))
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('beta')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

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

  it('asks the environment type, then its name defaulting to the type', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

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
    expect(input).toHaveBeenCalledWith(expect.objectContaining({default: 'production', message: 'Environment name'}))
  })

  it('rejects an empty custom environment name', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('staging').mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('qa')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const {validate} = callByMessage(input, 'Environment name') as {validate: (value: string) => string | true}
    expect(validate(' '.repeat(3))).toBe('Name cannot be empty')
    expect(validate('qa')).toBe(true)
  })

  it('prompts to overwrite with the project/env name and a false default', async () => {
    const existingProject = makeListedProject('id-acme', 'acme', {production: makeEnv('production')})
    vi.spyOn(configManager, 'listProjects').mockReturnValue([existingProject])
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(makeEnv('production'))
    vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('id-acme').mockResolvedValueOnce('production')
    vi.mocked(input).mockResolvedValueOnce('production')
    vi.mocked(confirm).mockResolvedValueOnce(false)

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(confirm).toHaveBeenCalledWith({default: false, message: '"acme/production" already exists. Overwrite?'})
  })

  it('accepts https but rejects http for a non-local environment', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const {validate} = callByMessage(input, 'WordPress URL') as {validate: (value: string) => string | true}
    expect(validate('https://example.com')).toBe(true)
    // production is not the "local" environment, so plain http is refused.
    expect(validate('http://example.com')).toMatch(/HTTPS/u)
  })

  it('accepts an http:// URL for the local environment', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('local').mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('local')
      .mockResolvedValueOnce('http://my-site.local')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const {validate} = callByMessage(input, 'WordPress URL') as {validate: (value: string) => string | true}
    expect(validate('http://my-site.local')).toBe(true)
  })

  it('prompts for username and application password with the expected shape', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const usernameCall = callByMessage(input, 'Username') as {validate: (value: string) => string | true}
    expect(usernameCall.validate(' '.repeat(3))).toBe('Username cannot be empty')
    expect(usernameCall.validate('admin')).toBe(true)

    expect(passwordPrompt).toHaveBeenCalledWith({
      mask: '*',
      message: 'Application password',
      validate: expect.any(Function),
    })
    const passwordCall = vi.mocked(passwordPrompt).mock.calls[0]?.[0] as {validate: (value: string) => string | true}
    expect(passwordCall.validate(' '.repeat(3))).toBe('Application password cannot be empty')
    expect(passwordCall.validate('secret')).toBe(true)
  })

  it('logs the follow-up hint after configuring', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('lps project switch'))
  })

  it('offers existing projects plus "Add a new project…" and selects the chosen one', async () => {
    const acme = makeListedProject('id-acme', 'acme', {})
    const beta = makeListedProject('id-beta', 'beta', {})
    vi.spyOn(configManager, 'listProjects').mockReturnValue([acme, beta])
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(beta)
    const setEnvironment = vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})

    vi.mocked(select)
      .mockResolvedValueOnce('id-beta')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('manual')
    vi.mocked(input).mockResolvedValueOnce('production').mockResolvedValueOnce('https://beta.com').mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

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

  it('validates the WordPress URL format', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('manual')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const {validate} = callByMessage(input, 'WordPress URL') as {validate: (value: string) => string | true}
    expect(validate('not a url')).toBe('Invalid URL')
    expect(validate('ftp://example.com')).toBe('URL must start with http:// or https://')
    expect(validate('https://example.com')).toBe(true)
  })

  it('prompts for the authentication mode with the expected options', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('manual')
    vi.mocked(input).mockResolvedValueOnce('mon site').mockResolvedValueOnce('production').mockResolvedValueOnce('https://example.com').mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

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
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('browser')
    vi.mocked(input).mockResolvedValueOnce('mon site').mockResolvedValueOnce('production').mockResolvedValueOnce('https://example.com')
    vi.mocked(diagnoseWpSite).mockResolvedValueOnce({ok: true, wpUrl: 'https://example.com/wp'})
    vi.mocked(authorizeWithBrowser).mockResolvedValueOnce({password: 'app-pass-1234', userLogin: 'admin'})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(diagnoseWpSite).toHaveBeenCalledWith('https://example.com')
    expect(authorizeWithBrowser).toHaveBeenCalledWith('https://example.com/wp', expect.any(Function))
    expect(input).not.toHaveBeenCalledWith(expect.objectContaining({message: 'Username'}))
    expect(passwordPrompt).not.toHaveBeenCalled()
    expect(setProject).toHaveBeenCalledWith(
      'new-id',
      expect.objectContaining({
        environments: {production: expect.objectContaining({appPassword: 'admin:app-pass-1234'})},
      }),
    )
  })

  it('falls back to manual credential entry when the pre-flight diagnostic fails', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('browser')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')
    vi.mocked(diagnoseWpSite).mockResolvedValueOnce({
      ok: false,
      reason: 'Could not reach the WordPress REST API.',
    })

    const cmd = make()
    const {warn} = silenceLogs(cmd)
    await cmd.run()

    expect(authorizeWithBrowser).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not reach the WordPress REST API.'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Falling back to manual credential entry.'))
    expect(setProject).toHaveBeenCalledWith(
      'new-id',
      expect.objectContaining({
        environments: {production: expect.objectContaining({appPassword: 'admin:secret'})},
      }),
    )
  })

  it('falls back to manual credential entry when the browser authorization flow fails', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)
    const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

    vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('browser')
    vi.mocked(input)
      .mockResolvedValueOnce('mon site')
      .mockResolvedValueOnce('production')
      .mockResolvedValueOnce('https://example.com')
      .mockResolvedValueOnce('admin')
    vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')
    vi.mocked(diagnoseWpSite).mockResolvedValueOnce({ok: true, wpUrl: 'https://example.com'})
    vi.mocked(authorizeWithBrowser).mockRejectedValueOnce(
      new Error('Authorization rejected in WordPress. You can enter credentials manually instead.'),
    )

    const cmd = make()
    const {warn} = silenceLogs(cmd)
    await cmd.run()

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Authorization rejected in WordPress.'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Falling back to manual credential entry.'))
    expect(setProject).toHaveBeenCalledWith(
      'new-id',
      expect.objectContaining({
        environments: {production: expect.objectContaining({appPassword: 'admin:secret'})},
      }),
    )
  })

  describe('Loopress Full bootstrap', () => {
    it('prompts and installs when Loopress Full is not detected and the user confirms', async () => {
      setUpNewProject()
      vi.mocked(isLoopressFullActive).mockResolvedValue(false)
      vi.mocked(confirm).mockResolvedValueOnce(true)

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({message: expect.stringContaining('Loopress Full was not detected')}),
      )
      expect(bootstrapLoopressFull).toHaveBeenCalledWith(expect.anything(), 'https://example.com', expect.any(Function))
    })

    it('does not install when the user declines the prompt', async () => {
      setUpNewProject()
      vi.mocked(isLoopressFullActive).mockResolvedValue(false)
      vi.mocked(confirm).mockResolvedValueOnce(false)

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(bootstrapLoopressFull).not.toHaveBeenCalled()
    })

    it('never prompts when Loopress Full is already active', async () => {
      setUpNewProject()
      vi.mocked(isLoopressFullActive).mockResolvedValue(true)

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(confirm).not.toHaveBeenCalled()
      expect(bootstrapLoopressFull).not.toHaveBeenCalled()
    })

    it('treats a detection failure as already installed rather than prompting', async () => {
      setUpNewProject()
      vi.mocked(isLoopressFullActive).mockRejectedValue(new Error('network hiccup'))

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(confirm).not.toHaveBeenCalled()
      expect(bootstrapLoopressFull).not.toHaveBeenCalled()
    })

    it('warns without failing the command when the automated install fails', async () => {
      setUpNewProject()
      vi.mocked(isLoopressFullActive).mockResolvedValue(false)
      vi.mocked(confirm).mockResolvedValueOnce(true)
      vi.mocked(bootstrapLoopressFull).mockRejectedValue(new Error('Could not install Loopress Full automatically.'))

      const cmd = make()
      const {warn} = silenceLogs(cmd)
      await expect(cmd.run()).resolves.toBeUndefined()

      expect(warn).toHaveBeenCalledWith('Could not install Loopress Full automatically.')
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
      vi.mocked(isLoopressFullActive).mockResolvedValue(false)
      vi.mocked(confirm).mockResolvedValueOnce(true)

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
  describe('details', () => {
    const loggedIn = {email: 'a@b.com', savedAt: '2024-01-01', token: 'jwt'}

    beforeEach(() => {
      spinnerLabels.length = 0
    })

    it('trims the environment name and drops every trailing slash of the URL', async () => {
      vi.spyOn(configManager, 'listProjects').mockReturnValue([])
      vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
      vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
      vi.spyOn(configManager, 'getProject').mockReturnValue(null)
      const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})
      vi.mocked(select).mockResolvedValueOnce('staging').mockResolvedValueOnce('manual')
      vi.mocked(input)
        .mockResolvedValueOnce('mon site')
        .mockResolvedValueOnce('  preprod  ')
        .mockResolvedValueOnce('https://example.com//')
        .mockResolvedValueOnce('admin')
      vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(setProject).toHaveBeenCalledWith('new-id', expect.objectContaining({environments: {preprod: expect.objectContaining({name: 'preprod', url: 'https://example.com'})}}))
    })

    it('keeps the Loopress link of an environment it overwrites', async () => {
      const existingProject = makeListedProject('id-acme', 'acme', {production: makeEnv('production')})
      vi.spyOn(configManager, 'listProjects').mockReturnValue([existingProject])
      vi.spyOn(configManager, 'getEnvironment').mockReturnValue({...makeEnv('production'), apiEnvironmentId: 'api-env-1'})
      vi.spyOn(configManager, 'getProject').mockReturnValue(existingProject)
      const setEnvironment = vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})
      vi.mocked(select).mockResolvedValueOnce('id-acme').mockResolvedValueOnce('production').mockResolvedValueOnce('manual')
      vi.mocked(confirm).mockResolvedValueOnce(true)
      vi.mocked(input).mockResolvedValueOnce('production').mockResolvedValueOnce('https://acme.com').mockResolvedValueOnce('admin')
      vi.mocked(passwordPrompt).mockResolvedValueOnce('secret')

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(setEnvironment).toHaveBeenCalledWith('id-acme', 'production', expect.objectContaining({apiEnvironmentId: 'api-env-1'}))
    })

    it('offers the Full install by default, under its spinner, logging each step', async () => {
      setUpNewProject()
      vi.mocked(isLoopressFullActive).mockResolvedValue(false)
      vi.mocked(confirm).mockResolvedValueOnce(true)
      vi.mocked(bootstrapLoopressFull).mockImplementation(async (_wp, _url, log) => {
        log('Installing the plugin')
      })

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(confirm).toHaveBeenCalledWith({
        default: true,
        message: 'Loopress Full was not detected on this site. Install it now? (creates a temporary admin account, removed automatically afterward)',
      })
      expect(spinnerLabels).toEqual(['Installing Loopress Full'])
      expect(log).toHaveBeenCalledWith('Installing the plugin')
    })

    it('logs what the browser authorization prints', async () => {
      vi.spyOn(configManager, 'listProjects').mockReturnValue([])
      vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')
      vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
      vi.spyOn(configManager, 'getProject').mockReturnValue(null)
      vi.spyOn(configManager, 'setProject').mockImplementation(() => {})
      vi.mocked(select).mockResolvedValueOnce('production').mockResolvedValueOnce('browser')
      vi.mocked(input).mockResolvedValueOnce('mon site').mockResolvedValueOnce('production').mockResolvedValueOnce('https://example.com')
      vi.mocked(diagnoseWpSite).mockResolvedValueOnce({ok: true, wpUrl: 'https://example.com'})
      vi.mocked(authorizeWithBrowser).mockImplementationOnce(async (_url, log) => {
        log('Open https://example.com/wp-admin/authorize-application.php')
        return {password: 'p', userLogin: 'admin'}
      })

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(log).toHaveBeenCalledWith('Open https://example.com/wp-admin/authorize-application.php')
    })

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
