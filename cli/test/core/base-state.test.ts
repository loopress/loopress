import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import type {SiteContext} from '../../src/adapters/state/site-snapshots.js'
import type {PullPlan} from '../../src/core/pull-plan.js'
import type {CommandContext} from '../../src/ports/command-context.js'

import {activateExclusions, isExcluded} from '../../src/adapters/files/exclude.js'
import {readLocalConfig} from '../../src/adapters/files/loopress-config.js'
import {readLastSeen} from '../../src/adapters/state/last-seen.js'
import {configManager} from '../../src/config/project-config.manager.js'
import {LoopressCommand} from '../../src/core/base.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv, makeListedProject} from '../helpers/project-fixtures.js'

vi.mock('../../src/adapters/files/loopress-config.js', () => ({readLocalConfig: vi.fn()}))
vi.mock('../../src/core/resource-state.js', () => ({
  getResourceStateProvider: () => ({local: async () => new Map([['location/primary', 'from the files']]), remote: async () => new Map([['location/primary', 'from the site']])}),
}))

// The protected members a command of the CLI builds on.
type Exposed = {
  alreadyPlanned: boolean
  commitLastSeen(dir: string): Promise<void>
  context: CommandContext
  localConfig: Record<string, unknown>
  log(message?: string): void
  logCiRefreshHint(envName: string): void
  markPlannedInFirstPass(file: string): void
  plannedInFirstPass(file: string): boolean
  planOnly: boolean
  productionConfirmed: boolean
  projectEnvironments: EnvironmentConfig[]
  projectId: string | undefined
  recordPullBaseline(resource: string, keys: Set<string>, scope: string, seenOnly?: Set<string>): void
  recordPulledKeys(resource: string, keys: Iterable<string>, seenOnly?: Iterable<string>): void
  recordWrittenStateId(resource: string, id: string): void
  refuseOrGoOn(plan: PullPlan): void
  rootDir: string
  siteConfig: EnvironmentConfig | undefined
  siteSnapshots: SiteContext
  warn(input: string): Error | string
  wpClient: unknown
}

class PlainCommand extends LoopressCommand {
  static override enableJsonFlag = true

  static async plan(check: (refusals: readonly string[]) => Promise<void>): Promise<void> {
    await this.checkPlans(check)
  }

  async run(): Promise<void> {}
}

class ExcludingCommand extends PlainCommand {
  static override honorsExclude = true
}

class OfflineCommand extends PlainCommand {
  static override optionalEnvironment = true
}

class ConfirmedCommand extends PlainCommand {
  static override flags = {'production-confirmed': LoopressCommand.dryRunFlag['dry-run']}
}

const expose = (command: LoopressCommand): Exposed => command as unknown as Exposed
const make = (argv: string[] = []): Exposed => expose(new PlainCommand(argv, fakeOclifConfig))

describe('LoopressCommand', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-base-state-'))
    vi.mocked(readLocalConfig).mockResolvedValue({})
  })

  afterEach(() => {
    activateExclusions({config: {}, cwd: rootDir, envName: 'local', honors: false})
    rmSync(rootDir, {force: true, recursive: true})
  })

  it('works from the project root by default', () => {
    expect(make().rootDir).toBe('.')
  })

  it('knows no environment before init', () => {
    expect(make().projectEnvironments).toEqual([])
  })

  it('prints what a function working on its context warns about', () => {
    const cmd = make()
    const {warn} = silenceLogs(cmd)

    cmd.context.warn('look here')

    expect(warn).toHaveBeenCalledWith('look here')
  })

  it('passes the warnings of the site snapshots on', () => {
    const cmd = make()
    cmd.siteConfig = makeEnv('local', 'https://acme.com')
    const {warn} = silenceLogs(cmd)

    cmd.siteSnapshots.warn('no snapshots on this site')

    expect(warn).toHaveBeenCalledWith('no snapshots on this site')
  })

  describe('init()', () => {
    function useProject(): void {
      const project = makeListedProject('id-acme', 'acme', {local: makeEnv('local', 'https://acme.test'), staging: makeEnv('staging', 'https://staging.acme.com')}, true)
      vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(project)
      vi.spyOn(configManager, 'getProject').mockReturnValue(project)
    }

    async function init(Command: new (argv: string[], config: typeof fakeOclifConfig) => LoopressCommand, argv: string[] = []): Promise<Exposed> {
      const cmd = new Command(argv, fakeOclifConfig)
      await cmd.init()
      return expose(cmd)
    }

    it('honors the exclusions of the environment only for a command that says so', async () => {
      useProject()
      vi.mocked(readLocalConfig).mockResolvedValue({environments: {local: {exclude: ['hooks/a.php']}}, rootDir: 'wp'})
      const file = join(process.cwd(), 'wp', 'hooks', 'a.php')

      await init(ExcludingCommand)
      expect(isExcluded(file)).toBe(true)
      await init(PlainCommand)
      expect(isExcluded(file)).toBe(false)
    })

    it('runs without an environment for a command that only needs loopress.json', async () => {
      vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(null)

      expect((await init(OfflineCommand)).siteConfig).toBeUndefined()
      await expect(init(PlainCommand)).rejects.toThrow()
      await expect(init(OfflineCommand, ['--env', 'staging'])).rejects.toThrow()
    })

    it('still resolves the environment of such a command when there is one', async () => {
      useProject()

      const byDefault = await init(OfflineCommand)
      expect(byDefault.siteConfig?.name).toBe('local')
      expect(byDefault.projectId).toBe('id-acme')
      expect(byDefault.projectEnvironments.map(({name}) => name)).toEqual(['local', 'staging'])
      expect((await init(OfflineCommand, ['--env', 'staging'])).siteConfig?.name).toBe('staging')
    })

    it('takes over the production confirmation of the command that runs it', async () => {
      useProject()

      expect((await init(ConfirmedCommand, ['--production-confirmed'])).productionConfirmed).toBe(true)
      expect((await init(ConfirmedCommand)).productionConfirmed).toBe(false)
    })
  })

  describe('the first pass of lps pull', () => {
    const plan: PullPlan = {
      changes: [],
      guarded: undefined,
      kept: [],
      orphanKeys: new Set(),
      orphans: [],
      refused: {flag: '--overwrite', names: ['a.json'], outsideGit: false},
      removals: [],
      seenKeys: new Set(),
      unpushed: [],
    }

    it('collects the refusals, prints nothing, and is over once done', async () => {
      const stdout = vi.spyOn(console, 'log').mockReturnValue()
      const stderr = vi.spyOn(console, 'error').mockReturnValue()
      const cmd = make()

      await PlainCommand.plan(async (refusals) => {
        expect(refusals).toEqual([])
        expect(cmd.planOnly).toBe(true)
        cmd.log('hidden')
        expect(cmd.warn('hidden')).toBe('hidden')
        expect(() => {
          cmd.siteConfig = makeEnv('local', 'https://acme.com')
          cmd.refuseOrGoOn(plan)
        }).toThrow('Refusing to pull over 1 file')
        expect(refusals).toEqual([expect.stringContaining('Refusing to pull over 1 file with uncommitted changes: a.json.')])
      })

      expect(stdout).not.toHaveBeenCalled()
      expect(stderr).not.toHaveBeenCalled()
      expect(cmd.planOnly).toBe(false)
      expect(cmd.alreadyPlanned).toBe(true)

      cmd.log('shown')
      cmd.warn('shown')
      expect(stdout).toHaveBeenCalledWith(expect.stringContaining('shown'))
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('shown'))
    })

    it('knows which files it planned, until the next one', async () => {
      const cmd = make()
      await PlainCommand.plan(async () => {
        cmd.markPlannedInFirstPass('loopress.json')
      })
      expect(cmd.plannedInFirstPass('loopress.json')).toBe(true)
      expect(cmd.plannedInFirstPass('composer.json')).toBe(false)

      await PlainCommand.plan(async () => {})
      expect(cmd.plannedInFirstPass('loopress.json')).toBe(false)
    })
  })

  describe('commitLastSeen()', () => {
    function pulling(): Exposed {
      const cmd = make()
      cmd.siteConfig = makeEnv('test', 'https://acme.com')
      cmd.localConfig = {rootDir}
      cmd.wpClient = {}
      silenceLogs(cmd)
      return cmd
    }

    const seen = async () => readLastSeen(rootDir, 'menu', 'test')

    it('records the pulled keys, and the ones it only saw', async () => {
      const cmd = pulling()
      cmd.recordPullBaseline('menu', new Set(['main']), '', new Set(['declined']))
      await cmd.commitLastSeen(rootDir)
      expect((await seen())?.keys).toEqual(new Set(['declined', 'main']))

      cmd.recordPullBaseline('menu', new Set(['main']), '')
      await cmd.commitLastSeen(rootDir)
      expect((await seen())?.keys).toEqual(new Set(['main']))
    })

    it('records the keys a pull wrote on its own, and the ones it only saw', async () => {
      const cmd = pulling()
      cmd.recordPulledKeys('menu', ['main'], ['declined'])
      await cmd.commitLastSeen(rootDir)
      expect((await seen())?.keys).toEqual(new Set(['declined', 'main']))

      cmd.recordPulledKeys('menu', ['main'])
      await cmd.commitLastSeen(rootDir)
      expect((await seen())?.keys).toEqual(new Set(['main']))
    })

    it('records nothing twice', async () => {
      const cmd = pulling()
      cmd.recordPullBaseline('menu', new Set(['main']), '')
      await cmd.commitLastSeen(rootDir)
      rmSync(join(rootDir, '.loopress'), {recursive: true})

      await cmd.commitLastSeen(rootDir)

      expect(await seen()).toBeUndefined()
    })

    it('records nothing in the first pass, not even later', async () => {
      const cmd = pulling()
      cmd.recordPullBaseline('menu', new Set(['main']), '')
      await PlainCommand.plan(async () => cmd.commitLastSeen(rootDir))
      expect(await seen()).toBeUndefined()

      await cmd.commitLastSeen(rootDir)
      expect(await seen()).toBeUndefined()
    })

    it('takes what the pull wrote besides its keys as the baseline, not what the site holds since', async () => {
      const cmd = pulling()
      cmd.recordWrittenStateId('menu', 'location/primary')
      cmd.recordPullBaseline('menu', new Set(['main']), '')
      await cmd.commitLastSeen(rootDir)
      expect((await seen())?.state?.get('location/primary')).toBe('from the site')

      rmSync(join(rootDir, '.loopress'), {recursive: true})
      cmd.recordPullBaseline('menu', new Set(['main']), '')
      cmd.recordWrittenStateId('menu', 'location/primary')
      await cmd.commitLastSeen(rootDir)
      expect((await seen())?.state?.get('location/primary')).toBe('from the files')
    })
  })

  it('shows the CI hint of a rotation on stderr under --json, whose stdout is the result', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const json = make(['--json'])
    const {log: muted} = silenceLogs(json)
    json.logCiRefreshHint('staging')
    expect(muted).not.toHaveBeenCalled()
    expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/staging.*\n$/su))

    const plain = make()
    const {log} = silenceLogs(plain)
    plain.logCiRefreshHint('staging')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('staging'))
    expect(stderr).toHaveBeenCalledOnce()
  })
})
