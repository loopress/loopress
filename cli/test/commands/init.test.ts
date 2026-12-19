import {confirm, input, select} from '@inquirer/prompts'
import {existsSync} from 'node:fs'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {ensureLfGitattributes, writeLocalConfig} from '../../src/adapters/files/loopress-config.js'
import Init from '../../src/commands/init.js'
import {configManager} from '../../src/config/project-config.manager.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeListedProject} from '../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
  input: vi.fn(),
  select: vi.fn(),
}))

// Tests run without a TTY; default to interactive so the prompt-driven flows stay testable,
// and flip to false in the tests that cover the non-interactive policy.
const interactive = vi.hoisted(() => ({value: true}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({
  isInteractive: () => interactive.value,
}))

vi.mock('node:fs', () => ({
  existsSync: vi.fn(() => false),
}))

vi.mock('../../src/adapters/files/loopress-config.js', () => ({
  ensureLfGitattributes: vi.fn(),
  writeLocalConfig: vi.fn(),
}))

function make(): Init {
  return new Init([], fakeOclifConfig)
}

describe('init', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetFakeOclifConfig()
    interactive.value = true
    vi.mocked(existsSync).mockReturnValue(false)
    vi.spyOn(configManager, 'listProjects').mockReturnValue([makeListedProject('id-acme', 'acme', {})])
  })

  it('fails immediately with instructions in a non-interactive terminal', async () => {
    interactive.value = false

    const cmd = make()
    silenceLogs(cmd)

    await expect(cmd.run()).rejects.toThrow(/needs a terminal.*commit a loopress\.json/u)
    expect(select).not.toHaveBeenCalled()
    expect(writeLocalConfig).not.toHaveBeenCalled()
  })

  it.each([
    [true, 'reports it'],
    [false, 'stays quiet'],
  ])('pins LF line endings in .gitattributes (changed: %s, %s)', async (isChanged) => {
    vi.mocked(ensureLfGitattributes).mockResolvedValueOnce(isChanged)
    vi.mocked(select).mockResolvedValueOnce('id-acme')
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(ensureLfGitattributes).toHaveBeenCalledOnce()
    const reported = log.mock.calls.some(([line]) => String(line).includes('✓ .gitattributes'))
    expect(reported).toBe(isChanged)
  })

  it('tells the user to commit before the first pull', async () => {
    vi.mocked(select).mockResolvedValueOnce('id-acme')
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    const next = log.mock.calls.map(([line]) => String(line)).find((line) => line.includes('Next:'))
    expect(next).toContain('git add loopress.json .gitattributes && git commit')
    expect(next).toContain('lps pull')
  })

  it('aborts without prompting further when the user declines to overwrite an existing config', async () => {
    vi.mocked(existsSync).mockReturnValue(true)
    vi.mocked(confirm).mockResolvedValueOnce(false)

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(confirm).toHaveBeenCalledWith({default: false, message: 'loopress.json already exists. Overwrite?'})
    expect(log).toHaveBeenCalledWith('Aborted.')
    expect(select).not.toHaveBeenCalled()
    expect(writeLocalConfig).not.toHaveBeenCalled()
  })

  it('proceeds with the prompts when the user confirms the overwrite', async () => {
    vi.mocked(existsSync).mockReturnValue(true)
    vi.mocked(confirm).mockResolvedValueOnce(true)
    vi.mocked(select).mockResolvedValueOnce('id-acme')
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).not.toHaveBeenCalledWith('Aborted.')
    expect(writeLocalConfig).toHaveBeenCalled()
  })

  it('offers configured projects plus a manual-entry option, and reports the chosen project label', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      makeListedProject('id-acme', 'acme', {}),
      makeListedProject('id-beta', 'beta', {}),
    ])
    vi.mocked(select).mockResolvedValueOnce('id-beta')
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(select).toHaveBeenCalledWith({
      choices: [
        {name: 'acme', value: 'id-acme'},
        {name: 'beta', value: 'id-beta'},
        {name: 'Enter a project ID manually', value: '__manual__'},
      ],
      message: 'WordPress project',
    })
    expect(log).toHaveBeenCalledWith('  Project:  beta')
  })

  it('prompts for a manual project ID when the user picks the manual-entry option', async () => {
    vi.mocked(select).mockResolvedValueOnce('__manual__')
    vi.mocked(input).mockResolvedValueOnce('manual-id').mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith('  Project:  manual-id')
  })

  it('rejects an empty manual project ID and accepts a non-empty one', async () => {
    vi.mocked(select).mockResolvedValueOnce('__manual__')
    vi.mocked(input).mockResolvedValueOnce('manual-id').mockResolvedValueOnce('.')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    const projectIdCall = vi.mocked(input).mock.calls[0]?.[0] as unknown as {message: string; validate: (value: string) => string | true}
    expect(projectIdCall.validate(' '.repeat(3))).toBe('Project ID cannot be empty')
    expect(projectIdCall.validate('manual-id')).toBe(true)
  })

  it('offers to run `lps project config` inline when no projects are configured, and continues with the created project', async () => {
    vi.spyOn(configManager, 'listProjects')
      .mockReturnValueOnce([])
      .mockReturnValue([makeListedProject('id-fresh', 'fresh', {})])
    vi.mocked(confirm).mockResolvedValueOnce(true)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValueOnce({})
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(fakeOclifConfig.runCommand).toHaveBeenCalledWith('project:config')
    expect(select).not.toHaveBeenCalledWith(expect.objectContaining({message: 'WordPress project'}))
    expect(input).not.toHaveBeenCalledWith(expect.objectContaining({message: 'Project ID'}))
    expect(log).toHaveBeenCalledWith('  Project:  fresh')
  })

  it('falls back to manual project ID entry when the inline project config is declined', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.mocked(confirm).mockResolvedValueOnce(false)
    vi.mocked(input).mockResolvedValueOnce('manual-id').mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalledWith('project:config')
    expect(log).toHaveBeenCalledWith('  Project:  manual-id')

    const projectIdCall = vi.mocked(input).mock.calls[0]?.[0] as unknown as {message: string; validate: (value: string) => string | true}
    expect(projectIdCall.message).toBe('Project ID')
    expect(projectIdCall.validate(' '.repeat(3))).toBe('Project ID cannot be empty')
    expect(projectIdCall.validate('manual-id')).toBe(true)
  })

  it('falls back to manual entry when the inline project config ends with still no project', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    vi.mocked(confirm).mockResolvedValueOnce(true)
    vi.mocked(fakeOclifConfig.runCommand).mockResolvedValueOnce({})
    vi.mocked(input).mockResolvedValueOnce('manual-id').mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith('Still no project configured, falling back to manual entry.')
    expect(log).toHaveBeenCalledWith('  Project:  manual-id')
  })

  it('leaves resource directories out of loopress.json so every command uses its default', async () => {
    vi.mocked(select).mockResolvedValueOnce('id-acme')
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(input).toHaveBeenCalledOnce()
    expect(writeLocalConfig).toHaveBeenCalledWith({projectId: 'id-acme', rootDir: '.'})
  })

  it('suggests the next command in the summary', async () => {
    vi.mocked(select).mockResolvedValueOnce('id-acme')
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith(expect.stringContaining('lps pull'))
    expect(log).toHaveBeenCalledWith(expect.stringContaining('lps doctor'))
  })

  it('prompts for the root directory with its default and reports it', async () => {
    vi.mocked(select).mockResolvedValueOnce('id-acme')
    vi.mocked(input).mockResolvedValueOnce('./wp-content')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(input).toHaveBeenCalledWith({default: '.', message: 'Root directory'})
    expect(log).toHaveBeenCalledWith('  Root:     ./wp-content')
  })

  it('never asks about a snippet provider: a snippet user adds one with `lps plugin add`', async () => {
    vi.mocked(select).mockResolvedValueOnce('id-acme')
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(select).toHaveBeenCalledOnce()
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
  })

  it('prints the full success banner', async () => {
    vi.mocked(select).mockResolvedValueOnce('id-acme')
    vi.mocked(input).mockResolvedValueOnce('.')

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith('\n✓ loopress.json created')
    expect(log).toHaveBeenCalledWith('  Project:  acme')
    expect(log).toHaveBeenCalledWith('  Root:     .')
  })
})
