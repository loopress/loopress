import {confirm} from '@inquirer/prompts'
import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import type * as RotateAppPassword from '../../src/adapters/wordpress/rotate-app-password.js'

import {readLocalConfig} from '../../src/adapters/files/loopress-config.js'
import {rotateAppPassword} from '../../src/adapters/wordpress/rotate-app-password.js'
import {configManager} from '../../src/config/project-config.manager.js'
import {LoopressCommand} from '../../src/core/base.js'
import {listrRenderer} from '../../src/core/pull-apply.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {makeCapabilities, makeLightCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv, makeListedProject, withoutToken} from '../helpers/project-fixtures.js'

vi.mock('../../src/adapters/files/loopress-config.js', () => ({
  readLocalConfig: vi.fn(),
}))

vi.mock('../../src/adapters/wordpress/rotate-app-password.js', async (importOriginal) => {
  const actual = await importOriginal<typeof RotateAppPassword>()
  return {...actual, rotateAppPassword: vi.fn()}
})

vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
}))

// Tests run without a TTY; keep that default and flip to true only in the tests that cover
// the interactive confirmation path.
const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({
  isInteractive: () => interactive.value,
}))

class TestCommand extends LoopressCommand {
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.yesFlag,
  }

  get resolvedDryRun(): boolean {
    return this.dryRun
  }

  get resolvedProjectId(): string {
    return this.projectId
  }

  get resolvedSiteConfig(): EnvironmentConfig {
    return this.siteConfig
  }

  get resolvedWp() {
    return this.wp
  }

  get resolvedYes(): boolean {
    return this.yes
  }

  async run(): Promise<void> {}

  setYes(value: boolean): void {
    this.yes = value
  }

  async testRemoveOrphanedFiles(dir: string, orphans: string[], reason: string): Promise<void> {
    await this.removeOrphanedFiles(dir, orphans, reason)
  }
}

// The globally active project (via `lps project switch`), holding the given environments.
function useActiveProject(environments: Record<string, EnvironmentConfig>): void {
  const project = makeListedProject('id-acme', 'acme', environments, true)
  vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(project)
  vi.spyOn(configManager, 'getProject').mockReturnValue(project)
}

function useActiveEnv(env: EnvironmentConfig): void {
  useActiveProject({[env.name]: env})
}

async function initWith(argv: string[]): Promise<TestCommand> {
  const cmd = new TestCommand(argv, fakeOclifConfig)
  await cmd.init()
  return cmd
}

describe('LoopressCommand.init', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    interactive.value = false
    vi.mocked(readLocalConfig).mockResolvedValue({})
  })

  it('falls back to the only environment of the active project when no flags are given', async () => {
    useActiveEnv(makeEnv('production', 'https://acme.com'))

    const cmd = await initWith([])

    expect(cmd.resolvedSiteConfig.url).toBe('https://acme.com')
    expect(cmd.resolvedSiteConfig.appPassword).toBe('user:pass')
    expect(cmd.resolvedProjectId).toBe('id-acme')
  })

  it('sets dryRun from the --dry-run flag', async () => {
    useActiveEnv(makeEnv('production'))

    const cmd = await initWith(['--dry-run'])
    expect(cmd.resolvedDryRun).toBe(true)

    const cmd2 = await initWith([])
    expect(cmd2.resolvedDryRun).toBe(false)
  })

  it('refuses an environment without a type', async () => {
    const untyped = Object.fromEntries(Object.entries(makeEnv('production')).filter(([key]) => key !== 'type'))
    vi.spyOn(configManager, 'getProject').mockReturnValue(makeListedProject('id-acme', 'acme', {production: untyped as unknown as EnvironmentConfig}, true))
    vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(makeListedProject('id-acme', 'acme', {production: untyped as unknown as EnvironmentConfig}, true))

    await expect(initWith([])).rejects.toThrow('Environment "production" has no type. Run `lps project config` to set it.')
  })

  it('does not fall back to the global environment when loopress.json is broken', async () => {
    vi.mocked(readLocalConfig).mockRejectedValue(new Error('loopress.json is not valid JSON.'))
    const getCurrentProject = vi.spyOn(configManager, 'getCurrentProject')

    await expect(initWith([])).rejects.toThrow('loopress.json is not valid JSON.')
    expect(getCurrentProject).not.toHaveBeenCalled()
  })

  it('sets yes from the --yes flag', async () => {
    useActiveEnv(makeEnv('production'))

    const cmd = await initWith(['--yes'])
    expect(cmd.resolvedYes).toBe(true)

    const cmd2 = await initWith([])
    expect(cmd2.resolvedYes).toBe(false)
  })

  it('resolves --env against the globally active project, beating the local default', async () => {
    useActiveProject({
      local: makeEnv('local', 'https://acme.local'),
      staging: makeEnv('staging', 'https://staging.acme.com'),
    })

    const cmd = await initWith(['--env', 'staging'])

    expect(cmd.resolvedSiteConfig.url).toBe('https://staging.acme.com')
  })

  it('resolves --env against the project pinned by loopress.json', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({projectId: 'id-acme'})
    vi.spyOn(configManager, 'getProject').mockReturnValue(
      makeListedProject('id-acme', 'acme', {
        production: makeEnv('production', 'https://acme.com'),
        staging: makeEnv('staging', 'https://staging.acme.com'),
      }),
    )

    const cmd = await initWith(['--env', 'staging'])

    expect(cmd.resolvedSiteConfig.url).toBe('https://staging.acme.com')
  })

  it('errors listing the available environments when --env names an unknown one', async () => {
    useActiveProject({production: makeEnv('production'), staging: makeEnv('staging')})

    await expect(initWith(['--env', 'nope'])).rejects.toThrow(
      /Environment "nope" not found in project "acme"\. Available: production, staging/u,
    )
  })

  it('errors with --env given but no project configured anywhere (no loopress.json, no active project)', async () => {
    vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(null)

    await expect(initWith(['--env', 'staging'])).rejects.toThrow('No project configured')
  })

  it('errors when no --env is given and no project is active', async () => {
    vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(null)

    await expect(initWith([])).rejects.toThrow('No project configured')
  })

  it('errors when the project pinned by loopress.json cannot be found', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({projectId: 'ghost'})
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)

    await expect(initWith([])).rejects.toThrow(/Project "ghost".*not found/u)
  })

  it('errors when the project pinned by loopress.json has no environments configured', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({projectId: 'id-acme'})
    vi.spyOn(configManager, 'getProject').mockReturnValue(makeListedProject('id-acme', 'acme', {}))

    await expect(initWith([])).rejects.toThrow(/has no environments configured/u)
  })

  it('auto-picks the single environment of a loopress.json-pinned project when no --env is given', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({projectId: 'id-acme'})
    vi.spyOn(configManager, 'getProject').mockReturnValue(
      makeListedProject('id-acme', 'acme', {production: makeEnv('production', 'https://acme.com')}),
    )

    const cmd = await initWith([])

    expect(cmd.resolvedSiteConfig.url).toBe('https://acme.com')
  })

  it('defaults to the local environment of a multi-environment project when no --env is given', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({projectId: 'id-acme'})
    vi.spyOn(configManager, 'getProject').mockReturnValue(
      makeListedProject('id-acme', 'acme', {
        local: makeEnv('local', 'https://acme.local'),
        production: makeEnv('production', 'https://acme.com'),
      }),
    )

    const cmd = await initWith([])

    expect(cmd.resolvedSiteConfig.url).toBe('https://acme.local')
  })

  it('errors on a multi-environment project with no local environment and no --env, listing them', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({projectId: 'id-acme'})
    vi.spyOn(configManager, 'getProject').mockReturnValue(
      makeListedProject('id-acme', 'acme', {
        production: makeEnv('production'),
        staging: makeEnv('staging'),
      }),
    )

    await expect(initWith([])).rejects.toThrow(/has no "local" environment, pass --env.*Available: production, staging/u)
  })
})

describe('LoopressCommand environment type check', () => {
  async function warningsFor(configured: string, reported: string): Promise<string[]> {
    useActiveEnv({...makeEnv('live'), type: configured as EnvironmentConfig['type']})
    const cmd = new TestCommand([], fakeOclifConfig)
    await cmd.init()
    vi.spyOn(cmd.resolvedWp, 'get').mockResolvedValue(makeCapabilities({environmentType: reported}))
    const warn = vi.spyOn(cmd, 'warn').mockImplementation((input) => input)
    await (cmd as unknown as {capabilities(): Promise<unknown>}).capabilities()
    await (cmd as unknown as {capabilities(): Promise<unknown>}).capabilities()
    return warn.mock.calls.map(([message]) => String(message))
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.mocked(readLocalConfig).mockResolvedValue({})
  })

  it('warns once when the site reports another type than the configured one', async () => {
    const warnings = await warningsFor('local', 'production')

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('configured as type "local", but the site says "production"')
  })

  it('counts "development" as local', async () => {
    expect(await warningsFor('local', 'development')).toEqual([])
  })

  it('stays quiet when the types agree', async () => {
    expect(await warningsFor('staging', 'staging')).toEqual([])
  })
})

describe('LoopressCommand single-resource capability check', () => {
  class HookCommand extends TestCommand {
    static override id = 'hook:push'
  }

  class PublishCommand extends TestCommand {
    static override id = 'api:publish'
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.mocked(readLocalConfig).mockResolvedValue({})
    useActiveEnv(makeEnv('production', 'https://acme.com'))
  })

  it('refuses a hook command on Loopress Light with the message lps push gives', async () => {
    vi.spyOn(HookCommand.prototype as unknown as {capabilities(): Promise<unknown>}, 'capabilities').mockResolvedValue(makeLightCapabilities())

    await expect(new HookCommand([], fakeOclifConfig).init()).rejects.toThrow('Not supported by production: hooks need Loopress Full. Install Loopress Full.')
  })

  it('lets the command run on a site that can hold the resource', async () => {
    vi.spyOn(HookCommand.prototype as unknown as {capabilities(): Promise<unknown>}, 'capabilities').mockResolvedValue(makeCapabilities())

    await expect(new HookCommand([], fakeOclifConfig).init()).resolves.toBeUndefined()
  })

  it('lets the command run when the capabilities cannot be read', async () => {
    vi.spyOn(HookCommand.prototype as unknown as {capabilities(): Promise<unknown>}, 'capabilities').mockRejectedValue(new Error('too old'))

    await expect(new HookCommand([], fakeOclifConfig).init()).resolves.toBeUndefined()
  })

  it('does not read the capabilities for a command that goes through the console', async () => {
    const spy = vi.spyOn(PublishCommand.prototype as unknown as {capabilities(): Promise<unknown>}, 'capabilities')

    await new PublishCommand([], fakeOclifConfig).init()
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('LoopressCommand.maybeAutoRotate', () => {
  const STALE_DATE = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readLocalConfig).mockResolvedValue({})
    vi.spyOn(configManager, 'setEnvironment').mockImplementation(() => {})
    vi.stubEnv('CI', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does nothing for a fresh app password', async () => {
    useActiveEnv(makeEnv('production', 'https://acme.com'))

    const cmd = await initWith([])

    expect(rotateAppPassword).not.toHaveBeenCalled()
    expect(cmd.resolvedSiteConfig.appPassword).toBe('user:pass')
  })

  it('rotates and persists when the app password is older than 90 days', async () => {
    const staleEnv = makeEnv('production', 'https://acme.com', 'user:pass', STALE_DATE)
    useActiveEnv(staleEnv)
    const rotated = makeEnv('production', 'https://acme.com', 'user:new-pass')
    vi.mocked(rotateAppPassword).mockResolvedValue(rotated)
    const setEnvironment = vi.spyOn(configManager, 'setEnvironment')

    const cmd = await initWith([])

    expect(rotateAppPassword).toHaveBeenCalledExactlyOnceWith(staleEnv)
    expect(cmd.resolvedSiteConfig.appPassword).toBe('user:new-pass')
    expect(setEnvironment).toHaveBeenCalledWith('id-acme', 'production', rotated)
  })

  it('prints the CI refresh hint after a rotation, and not otherwise', async () => {
    const log = vi.spyOn(LoopressCommand.prototype, 'log').mockImplementation(() => {})
    useActiveEnv(makeEnv('production', 'https://acme.com'))
    await initWith([])
    expect(log).not.toHaveBeenCalled()

    useActiveEnv(makeEnv('production', 'https://acme.com', 'user:pass', STALE_DATE))
    vi.mocked(rotateAppPassword).mockResolvedValue(makeEnv('production', 'https://acme.com', 'user:new-pass'))
    await initWith([])
    expect(log).toHaveBeenCalledWith(expect.stringContaining("lps project export --env 'production'"))
  })

  it('does not rotate during --dry-run', async () => {
    useActiveEnv(makeEnv('production', 'https://acme.com', 'user:pass', STALE_DATE))

    await initWith(['--dry-run'])

    expect(rotateAppPassword).not.toHaveBeenCalled()
  })

  it('swallows a rotation failure and keeps the existing credential usable', async () => {
    useActiveEnv(makeEnv('production', 'https://acme.com', 'user:pass', STALE_DATE))
    vi.mocked(rotateAppPassword).mockRejectedValue(new Error('site unreachable'))

    const cmd = await initWith([])

    expect(cmd.resolvedSiteConfig.appPassword).toBe('user:pass')
  })

  it('does not rotate in CI and warns instead, the runner cannot persist the new password', async () => {
    vi.stubEnv('CI', 'true')
    useActiveEnv(makeEnv('production', 'https://acme.com', 'user:pass', STALE_DATE))
    const cmd = new TestCommand([], fakeOclifConfig)
    const {warn} = silenceLogs(cmd)

    await cmd.init()

    expect(rotateAppPassword).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/older than 90 days.*lps project rotate/u))
  })

  it('skips environments without a token', async () => {
    const env = makeEnv('production', 'https://acme.com', 'user:pass', STALE_DATE)
    useActiveEnv(withoutToken(env))

    await initWith([])

    expect(rotateAppPassword).not.toHaveBeenCalled()
  })
})

function makeCmd(): {cmd: TestCommand; logs: ReturnType<typeof silenceLogs>} {
  const cmd = new TestCommand([], fakeOclifConfig)
  const logs = silenceLogs(cmd)
  return {cmd, logs}
}

describe('LoopressCommand.removeOrphanedFiles', () => {
  let dir: string

  beforeEach(() => {
    vi.clearAllMocks()
    interactive.value = false
    dir = mkdtempSync(join(tmpdir(), 'lps-remove-orphans-test-'))
    writeFileSync(join(dir, 'orphan.json'), '{}')
    writeFileSync(join(dir, 'kept.json'), '{}')
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('does nothing when there are no orphans', async () => {
    const {cmd, logs} = makeCmd()

    await cmd.testRemoveOrphanedFiles(dir, [], 'no longer present on WordPress')

    expect(logs.warn).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'orphan.json'))).toBe(true)
  })

  it('removes the files and warns without prompting outside a TTY', async () => {
    const {cmd, logs} = makeCmd()

    await cmd.testRemoveOrphanedFiles(dir, ['orphan.json'], 'no longer present on WordPress')

    expect(confirm).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'orphan.json'))).toBe(false)
    expect(existsSync(join(dir, 'kept.json'))).toBe(true)
    expect(logs.warn).toHaveBeenCalledWith('Removed 1 local file no longer present on WordPress: orphan.json')
  })

  it('shows the list and asks in a TTY, removing when accepted', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(true)
    const {cmd, logs} = makeCmd()

    await cmd.testRemoveOrphanedFiles(dir, ['orphan.json'], 'no longer present on WordPress')

    expect(confirm).toHaveBeenCalledWith({
      default: true,
      message: 'Remove 1 local file no longer present on WordPress: orphan.json?',
    })
    expect(existsSync(join(dir, 'orphan.json'))).toBe(false)
    expect(logs.warn).not.toHaveBeenCalled()
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Removed 1 local file'))
  })

  it('keeps the files when the confirmation is declined', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(false)
    const {cmd, logs} = makeCmd()

    await cmd.testRemoveOrphanedFiles(dir, ['orphan.json'], 'no longer present on WordPress')

    expect(existsSync(join(dir, 'orphan.json'))).toBe(true)
    expect(logs.warn).not.toHaveBeenCalled()
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Kept 1 local file'))
  })

  it('skips the prompt with --yes even in a TTY', async () => {
    interactive.value = true
    const {cmd, logs} = makeCmd()
    cmd.setYes(true)

    await cmd.testRemoveOrphanedFiles(dir, ['orphan.json'], 'no longer present on WordPress')

    expect(confirm).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'orphan.json'))).toBe(false)
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Removed 1 local file'))
  })
})

describe('LoopressCommand.wp', () => {
  it('constructs the WpClient lazily, and only once', () => {
    const {cmd} = makeCmd()
    ;(cmd as unknown as {siteConfig: EnvironmentConfig}).siteConfig = makeEnv('production', 'https://acme.com')

    const first = cmd.resolvedWp
    const second = cmd.resolvedWp

    expect(first).toBe(second)
  })

  it('errors clearly when the environment has no token configured', () => {
    const {cmd} = makeCmd()
    ;(cmd as unknown as {siteConfig: EnvironmentConfig}).siteConfig = {
      ...makeEnv('production', 'https://acme.com'),
      appPassword: '',
    }

    expect(() => cmd.resolvedWp).toThrow(/No credentials configured/u)
  })
})

describe('listrRenderer', () => {
  const original = Object.getOwnPropertyDescriptor(process.stdout, 'columns')
  const setColumns = (value: number | undefined) =>
    Object.defineProperty(process.stdout, 'columns', {configurable: true, value})

  afterEach(() => {
    if (original) Object.defineProperty(process.stdout, 'columns', original)
    else delete (process.stdout as {columns?: number}).columns
  })

  it('uses the default renderer on a terminal with a width', () => {
    setColumns(120)
    expect(listrRenderer(false)).toBe('default')
  })

  it.each([0, undefined])('falls back to the simple renderer when columns is %s', (columns) => {
    setColumns(columns)
    expect(listrRenderer(false)).toBe('simple')
  })

  it('stays silent for JSON output whatever the width', () => {
    setColumns(0)
    expect(listrRenderer(true)).toBe('silent')
  })
})

describe('the JSON of a usage error', () => {
  it('holds the message and none of the parser context', async () => {
    const cmd = new TestCommand(['--nope'], fakeOclifConfig)
    const error: unknown = await (cmd as unknown as {parse(command: unknown): Promise<unknown>}).parse(TestCommand).catch((error_: unknown) => error_)
    expect(error).toHaveProperty('parse')

    const json = (cmd as unknown as {toErrorJson(error: unknown): unknown}).toErrorJson(error)

    expect(json).toEqual({error: {message: expect.stringContaining('--nope'), name: 'Error', oclif: expect.anything()}})
  })
})
