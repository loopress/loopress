import {confirm} from '@inquirer/prompts'
import {existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {afterEach, assert, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLocalConfig} from '../../src/adapters/files/loopress-config.js'
import Promote from '../../src/commands/promote.js'
import {configManager} from '../../src/config/project-config.manager.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv, makeListedProject} from '../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
}))

vi.mock('../../src/adapters/files/loopress-config.js', () => ({
  readLocalConfig: vi.fn(),
}))

const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({
  isInteractive: () => interactive.value,
}))

const ci = vi.hoisted(() => ({provider: true}))
vi.mock('../../src/utils/ci.js', () => ({isCi: () => ci.provider, isKnownCiProvider: () => ci.provider}))

const PROJECT = makeListedProject(
  'id-acme',
  'acme',
  {
    production: makeEnv('production', 'https://acme.com'),
    staging: makeEnv('staging', 'https://staging.acme.com'),
  },
  true,
)

const byName = (a: string, b: string): number => a.localeCompare(b)

function make(argv: string[]) {
  const cmd = new Promote(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  return {cmd, logs}
}

describe('promote', () => {
  beforeEach(() => {
    resetFakeOclifConfig()
    vi.clearAllMocks()
    interactive.value = false
    ci.provider = true
    vi.mocked(readLocalConfig).mockResolvedValue({})
    vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(PROJECT)
  })

  it('pulls from <from> then pushes to <to>, both with the env and --yes', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make(['staging', 'production', '--yes'])

    const result = await cmd.run()

    expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(1, 'pull', ['--env', 'staging', '--yes'])
    expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(2, 'push', ['--env', 'production', '--yes', '--skip', 'app'])
    expect(result).toEqual({from: 'staging', status: 'promoted', to: 'production'})
  })

  it('forwards --skip-unsupported to both the pull and the push', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make(['staging', 'production', '--yes', '--skip-unsupported'])

    await cmd.run()

    expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(1, 'pull', ['--env', 'staging', '--yes', '--skip-unsupported'])
    expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(2, 'push', ['--env', 'production', '--yes', '--skip-unsupported', '--skip', 'app'])
  })

  it('forwards --overwrite to the push only, never to the pull', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make(['staging', 'production', '--yes', '--overwrite'])

    await cmd.run()

    expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(1, 'pull', ['--env', 'staging', '--yes'])
    expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(2, 'push', ['--env', 'production', '--yes', '--overwrite', '--skip', 'app'])
  })

  it('on --dry-run, really pulls into a scratch copy of the project and dry-runs the push from it', async () => {
    const project = mkdtempSync(join(tmpdir(), 'lps-promote-test-'))
    writeFileSync(join(project, 'loopress.json'), '{}')
    // Stryker's worker-thread pool disallows process.chdir(), so the cwd is faked instead.
    let cwd = project
    vi.spyOn(process, 'cwd').mockImplementation(() => cwd)
    vi.spyOn(process, 'chdir').mockImplementation((dir) => {
      cwd = resolve(dir)
    })
    const cwds: string[] = []
    let hadLocalConfig = false
    const noRotate: Array<string | undefined> = []
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async () => {
      cwds.push(process.cwd())
      noRotate.push(process.env.LOOPRESS_NO_AUTO_ROTATE)
      hadLocalConfig = existsSync(join(cwd, 'loopress.json'))
      writeFileSync(join(cwd, 'pulled.txt'), 'from staging')
      return {}
    })
    const {cmd} = make(['staging', 'production', '--dry-run'])

    try {
      const result = await cmd.run()

      expect(confirm).not.toHaveBeenCalled()
      expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(1, 'pull', ['--env', 'staging', '--yes'])
      expect(fakeOclifConfig.runCommand).toHaveBeenNthCalledWith(2, 'push', ['--env', 'production', '--yes', '--dry-run', '--skip', 'app'])
      expect(result).toEqual({from: 'staging', status: 'dry-run', to: 'production'})
      expect(cwds[0]).not.toBe(project)
      expect(cwds[1]).toBe(cwds[0])
      expect(hadLocalConfig).toBe(true)
      assert(cwds[0])
      expect(existsSync(cwds[0])).toBe(false)
      expect(cwd).toBe(project)
      expect(existsSync(join(project, 'pulled.txt'))).toBe(false)
      expect(noRotate).toEqual(['1', '1'])
      expect(process.env.LOOPRESS_NO_AUTO_ROTATE).toBeUndefined()
    } finally {
      rmSync(project, {force: true, recursive: true})
    }
  })

  it.each([['an absolute rootDir', {rootDir: '/elsewhere'}], ['a resource dir escaping the project', {snippetDir: '../shared/snippets'}]])(
    'refuses --dry-run with %s, the scratch pull would write outside the copy',
    async (_label, localConfig) => {
      vi.mocked(readLocalConfig).mockResolvedValue(localConfig)
      const {cmd} = make(['staging', 'production', '--dry-run'])

      await expect(cmd.run()).rejects.toThrow(/--dry-run can't preview safely: .* is outside the project\. Run `lps diff --env <from> --against <to>` instead\./u)
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    },
  )

  it('errors, listing the available environments, when <from> is unknown', async () => {
    const {cmd} = make(['nope', 'production', '--yes'])

    await expect(cmd.run()).rejects.toThrow(/Environment "nope" not found in project "acme"\. Available: production, staging/u)
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
  })

  it('errors when <from> and <to> are the same environment', async () => {
    const {cmd} = make(['staging', 'staging', '--yes'])

    await expect(cmd.run()).rejects.toThrow('<from> and <to> must be different environments.')
  })

  it('errors when no project is configured', async () => {
    vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(null)
    const {cmd} = make(['staging', 'production', '--yes'])

    await expect(cmd.run()).rejects.toThrow('No project configured. Run `lps project config` first.')
  })

  it('resolves the project pinned by loopress.json', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({projectId: 'id-acme'})
    vi.spyOn(configManager, 'getProject').mockReturnValue(PROJECT)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd} = make(['staging', 'production', '--yes'])

    await cmd.run()

    expect(configManager.getProject).toHaveBeenCalledWith('id-acme')
    expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(2)
  })

  it('does not push when the pull fails', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('2 resources failed to pull.'))
    const {cmd} = make(['staging', 'production', '--yes'])

    await expect(cmd.run()).rejects.toThrow(/Pull from staging failed, nothing was pushed to production\. Your local files may already hold part of staging, review them before pushing\. 2 resources failed to pull\./u)
    expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(1)
  })

  describe('confirmation', () => {
    it('refuses outside a TTY without --yes', async () => {
      const {cmd} = make(['staging', 'production'])

      await expect(cmd.run()).rejects.toThrow(/is of type "production".*Pass --yes from a CI pipeline/su)
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    })

    it('prompts in a TTY and aborts when declined', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(false)
      const {cmd} = make(['staging', 'production'])

      await expect(cmd.run()).rejects.toThrow('Aborted.')
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    })

    it('prompts in a TTY and proceeds when accepted', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make(['production', 'staging'])

      await cmd.run()

      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({default: true}))
      expect(fakeOclifConfig.runCommand).toHaveBeenCalledTimes(2)
    })

    it('goes by the environment type, not its name: a production-typed "live" warns and defaults to no', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(
        makeListedProject('id-acme', 'acme', {live: {...makeEnv('live', 'https://acme.com'), type: 'production'}, staging: makeEnv('staging', 'https://staging.acme.com')}, true),
      )
      const {cmd} = make(['staging', 'live'])

      await cmd.run()

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({default: false, message: expect.stringContaining('"live" is a production environment')}),
      )
    })

    it('does not treat an environment named production but typed staging as production', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(
        makeListedProject('id-acme', 'acme', {production: {...makeEnv('production'), type: 'staging'}, staging: makeEnv('staging', 'https://staging.acme.com')}, true),
      )
      const {cmd} = make(['staging', 'production'])

      await cmd.run()

      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({default: true}))
    })

    it('refuses --yes alone into a production-typed environment outside a recognized CI', async () => {
      ci.provider = false
      const {cmd} = make(['staging', 'production', '--yes'])

      await expect(cmd.run()).rejects.toThrow(/never with --yes alone/u)
      expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
    })

    it('defaults the prompt to no and names production when <to> is production', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
      const {cmd} = make(['staging', 'production'])

      await cmd.run()

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({default: false, message: expect.stringContaining('production environment')}),
      )
    })
  })

  it('logs each phase and the outcome', async () => {
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValue({})
    const {cmd, logs} = make(['staging', 'production', '--yes'])

    await cmd.run()

    expect(logs.log.mock.calls.map((call) => call[0])).toEqual([
      '\n=== Pulling from staging (https://staging.acme.com) ===',
      '\n=== Pushing to production (https://acme.com) ===',
      '\nstaging promoted to production.',
    ])
  })

  it('refuses a non-production target outside a TTY without --yes, with no production warning', async () => {
    const {cmd} = make(['production', 'staging'])

    await expect(cmd.run()).rejects.toThrow(
      /^This overwrites local tracked files with production and pushes them to staging \(https:\/\/staging\.acme\.com\)\. Pass --yes to confirm\.$/u,
    )
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
  })

  it('errors when the project has no environments', async () => {
    vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(makeListedProject('id-empty', 'empty', {}, true))
    const {cmd} = make(['staging', 'production', '--yes'])

    await expect(cmd.run()).rejects.toThrow('Project "empty" has no environments configured. Run `lps project config` to add one.')
  })

  describe('--dry-run scratch copy', () => {
    let project: string
    let cwd: string

    beforeEach(() => {
      project = mkdtempSync(join(tmpdir(), 'lps-promote-test-'))
      writeFileSync(join(project, 'loopress.json'), '{}')
      cwd = project
      // Stryker's worker-thread pool disallows process.chdir(), so the cwd is faked instead.
      vi.spyOn(process, 'cwd').mockImplementation(() => cwd)
      vi.spyOn(process, 'chdir').mockImplementation((dir) => {
        cwd = resolve(dir)
      })
    })

    afterEach(() => {
      rmSync(project, {force: true, recursive: true})
    })

    it('logs the preview outcome, copies everything but .git and node_modules, and restores LOOPRESS_NO_AUTO_ROTATE', async () => {
      for (const dir of ['.git', 'node_modules', 'hooks']) {
        mkdirSync(join(project, dir))
        writeFileSync(join(project, dir, 'file.txt'), '')
      }

      let copied: string[] = []
      vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async () => {
        copied = readdirSync(cwd).toSorted(byName)
        return {}
      })
      process.env.LOOPRESS_NO_AUTO_ROTATE = '0'
      const {cmd, logs} = make(['staging', 'production', '--dry-run'])

      try {
        await cmd.run()

        expect(copied).toEqual(['hooks', 'loopress.json'])
        expect(process.env.LOOPRESS_NO_AUTO_ROTATE).toBe('0')
        expect(logs.log).toHaveBeenLastCalledWith('\n[dry-run] staging would be promoted to production.')
      } finally {
        delete process.env.LOOPRESS_NO_AUTO_ROTATE
      }
    })

    it('does not claim local files changed when the preview pull fails', async () => {
      vi.mocked(fakeOclifConfig.runCommand).mockRejectedValueOnce(new Error('2 resources failed to pull.'))
      const {cmd} = make(['staging', 'production', '--dry-run'])

      await expect(cmd.run()).rejects.toThrow(/^Pull from staging failed, nothing was pushed to production\. 2 resources failed to pull\.$/u)
    })

    it('removes the scratch directory when the copy fails', async () => {
      cwd = join(project, 'missing')
      // A temporary root of its own: parallel workers can't add or remove scratch directories in it.
      const root = join(project, 'tmp')
      mkdirSync(root)
      vi.stubEnv('TMPDIR', root)
      const {cmd} = make(['staging', 'production', '--dry-run'])

      try {
        await expect(cmd.run()).rejects.toThrow(/ENOENT/u)
        expect(readdirSync(root)).toEqual([])
        expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
      } finally {
        vi.unstubAllEnvs()
      }
    })
  })
})
