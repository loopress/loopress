import {beforeEach, describe, expect, it, vi} from 'vitest'

import {readLocalConfig} from '../../src/adapters/files/loopress-config.js'
import * as capabilitiesLib from '../../src/adapters/wordpress/capabilities.js'
import Status from '../../src/commands/status.js'
import {configManager} from '../../src/config/project-config.manager.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {makeCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv, makeListedProject} from '../helpers/project-fixtures.js'

vi.mock('../../src/adapters/files/loopress-config.js', () => ({
  readLocalConfig: vi.fn(),
}))

function make(argv: string[] = []): Status {
  return new Status(argv, fakeOclifConfig)
}

// `pinned`: the project comes from loopress.json, otherwise it's the globally active one.
function useProject(environments: Record<string, EnvironmentConfig>, {pinned = false} = {}): void {
  const project = makeListedProject('id-acme', 'acme', environments, !pinned)
  vi.mocked(readLocalConfig).mockResolvedValue(pinned ? {projectId: 'id-acme'} : {})
  vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(pinned ? null : project)
  vi.spyOn(configManager, 'getProject').mockReturnValue(project)
}

const NO_PROJECT = 'No project configured. Run `lps project config` first.'

describe('status', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // --env asks the site: never the network.
    vi.spyOn(capabilitiesLib, 'getCapabilities').mockResolvedValue(makeCapabilities())
  })

  it('reports when no project is active at all', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({})
    vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(null)

    const cmd = make()
    const {log} = silenceLogs(cmd)
    const result = await cmd.run()

    expect(log).toHaveBeenCalledWith(NO_PROJECT)
    expect(result).toMatchObject({note: NO_PROJECT})
  })

  it('reports the only environment of the globally active project', async () => {
    useProject({production: makeEnv('production', 'https://acme.com')})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    const result = await cmd.run()

    expect(log).toHaveBeenCalledWith('Project:  acme (production)')
    expect(log).toHaveBeenCalledWith('URL:      https://acme.com')
    expect(log).toHaveBeenCalledWith('Config dir: /fake/config')
    expect(log).toHaveBeenCalledWith('Data dir:   /fake/data')
    expect(result).toEqual({
      configDir: '/fake/config',
      dataDir: '/fake/data',
      environment: 'production',
      environmentType: 'production',
      project: 'acme (production)',
      url: 'https://acme.com',
    })
  })

  it('reports when the pinned project no longer exists', async () => {
    vi.mocked(readLocalConfig).mockResolvedValue({projectId: 'ghost'})
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)

    const cmd = make()
    const {log} = silenceLogs(cmd)
    const result = await cmd.run()

    expect(log).toHaveBeenCalledWith('loopress.json pins project "ghost", but it no longer exists.')
    expect(log).toHaveBeenCalledWith('Run `lps project config` to configure it.')
    expect(result).toMatchObject({
      note: 'loopress.json pins project "ghost", but it no longer exists. Run `lps project config` to configure it.',
    })
  })

  it('reports when the project has no environments', async () => {
    useProject({}, {pinned: true})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    const result = await cmd.run()

    expect(log).toHaveBeenCalledWith('Project:  acme')
    expect(log).toHaveBeenCalledWith('No environments configured for this project. Run `lps project config` to add one.')
    expect(result).toMatchObject({
      note: 'No environments configured for this project. Run `lps project config` to add one.',
      project: 'acme',
    })
  })

  it('reports the local environment of a multi-environment project', async () => {
    useProject(
      {local: makeEnv('local', 'https://acme.local'), production: makeEnv('production', 'https://acme.com')},
      {pinned: true},
    )

    const cmd = make()
    const {log} = silenceLogs(cmd)
    const result = await cmd.run()

    expect(log).toHaveBeenCalledWith('Project:  acme (local)')
    expect(result).toMatchObject({environment: 'local', project: 'acme (local)', url: 'https://acme.local'})
  })

  it('warns when several environments and no local one leave no default', async () => {
    useProject({production: makeEnv('production'), staging: makeEnv('staging')}, {pinned: true})

    const cmd = make()
    const {log, warn} = silenceLogs(cmd)
    const result = await cmd.run()

    const note = '"acme" has no "local" environment, pass --env to pick one.'
    expect(log).toHaveBeenCalledWith('Project:  acme (no default environment)')
    expect(log).toHaveBeenCalledWith('Environments: production, staging')
    expect(warn).toHaveBeenCalledWith(note)
    expect(result).toMatchObject({environments: ['production', 'staging'], note, project: 'acme'})
    expect(result).not.toHaveProperty('environment')
  })

  describe('--env', () => {
    it('shows the environment --env would target, beating the local default', async () => {
      useProject({local: makeEnv('local', 'https://acme.local'), staging: makeEnv('staging', 'https://staging.acme.com')})

      const cmd = make(['--env', 'staging'])
      const {log} = silenceLogs(cmd)
      const result = await cmd.run()

      expect(log).toHaveBeenCalledWith('Project:  acme (staging, via --env)')
      expect(log).toHaveBeenCalledWith('URL:      https://staging.acme.com')
      expect(result).toMatchObject({environment: 'staging', project: 'acme (staging, via --env)', url: 'https://staging.acme.com'})
    })

    it('resolves --env within the project pinned by loopress.json', async () => {
      useProject({staging: makeEnv('staging', 'https://staging.acme.com')}, {pinned: true})

      const cmd = make(['--env', 'staging'])
      const {log} = silenceLogs(cmd)
      const result = await cmd.run()

      expect(log).toHaveBeenCalledWith('Project:  acme (staging, via --env)')
      expect(result).toMatchObject({environment: 'staging', project: 'acme (staging, via --env)', url: 'https://staging.acme.com'})
    })

    it('reports "no project configured" for --env when no project can be resolved', async () => {
      vi.mocked(readLocalConfig).mockResolvedValue({})
      vi.spyOn(configManager, 'getCurrentProject').mockReturnValue(null)

      const cmd = make(['--env', 'staging'])
      const {log} = silenceLogs(cmd)
      const result = await cmd.run()

      expect(log).toHaveBeenCalledWith(NO_PROJECT)
      expect(result).toMatchObject({note: NO_PROJECT})
    })

    it('errors listing the available environments when --env names an unknown one', async () => {
      useProject({production: makeEnv('production'), staging: makeEnv('staging')})

      const cmd = make(['--env', 'nope'])
      silenceLogs(cmd)

      await expect(cmd.run()).rejects.toThrow(
        /Environment "nope" not found in project "acme"\. Available: production, staging/u,
      )
    })
  })

  describe('with --env', () => {
    it('prints the WordPress and PHP minors the site runs', async () => {
      useProject({production: makeEnv('production', 'https://acme.com')}, {pinned: true})
      vi.spyOn(capabilitiesLib, 'getCapabilities').mockResolvedValue(makeCapabilities({runtime: {php: '8.1.27', wordpress: '6.6.2'}}))

      const cmd = make(['--env', 'production'])
      const {log} = silenceLogs(cmd)
      const result = await cmd.run()

      expect(log).toHaveBeenCalledWith('Runtime:  WordPress 6.6, PHP 8.1')
      expect(result).toMatchObject({php: '8.1', wordpress: '6.6'})
    })

    it('says so when the plugin does not report them', async () => {
      useProject({production: makeEnv('production', 'https://acme.com')}, {pinned: true})
      vi.spyOn(capabilitiesLib, 'getCapabilities').mockResolvedValue(makeCapabilities())

      const cmd = make(['--env', 'production'])
      const {log} = silenceLogs(cmd)
      const result = await cmd.run()

      expect(log).toHaveBeenCalledWith(expect.stringContaining('Runtime:  unknown'))
      expect(result).not.toHaveProperty('wordpress')
    })

    it('does not fail when the site is unreachable', async () => {
      useProject({production: makeEnv('production', 'https://acme.com')}, {pinned: true})
      vi.spyOn(capabilitiesLib, 'getCapabilities').mockRejectedValue(new Error('ECONNREFUSED'))

      const cmd = make(['--env', 'production'])
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(log).toHaveBeenCalledWith('Runtime:  unknown (ECONNREFUSED)')
    })
  })

  describe('runtime line', () => {
    it('never asks the site without --env, and ends with the config and data dirs', async () => {
      useProject({production: makeEnv('production', 'https://acme.com')})

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(capabilitiesLib.getCapabilities).not.toHaveBeenCalled()
      expect(log.mock.calls.slice(-3).map((call) => call[0])).toEqual(['', `Config dir: ${fakeOclifConfig.configDir}`, `Data dir:   ${fakeOclifConfig.dataDir}`])
    })

    it('asks the site of the globally active project with --env', async () => {
      useProject({production: makeEnv('production', 'https://acme.com')})
      vi.spyOn(capabilitiesLib, 'getCapabilities').mockResolvedValue(makeCapabilities({runtime: {php: '8.2.1', wordpress: '6.7.1'}}))

      const cmd = make(['--env', 'production'])
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(log).toHaveBeenCalledWith('Runtime:  WordPress 6.7, PHP 8.2')
    })

    it('says it has no credentials for an environment without an application password', async () => {
      useProject({production: makeEnv('production', 'https://acme.com', '')}, {pinned: true})

      const cmd = make(['--env', 'production'])
      const {log} = silenceLogs(cmd)
      const result = await cmd.run()

      expect(log).toHaveBeenCalledWith('Runtime:  unknown (no credentials for this environment)')
      expect(capabilitiesLib.getCapabilities).not.toHaveBeenCalled()
      expect(result).not.toHaveProperty('php')
    })

    it('says the plugin must be updated when it does not report the runtime', async () => {
      useProject({production: makeEnv('production', 'https://acme.com')}, {pinned: true})

      const cmd = make(['--env', 'production'])
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(log).toHaveBeenCalledWith('Runtime:  unknown (the Loopress plugin on this site does not report it, update it)')
    })
  })

  it('leaves a blank line after the environments when there is no default one', async () => {
    useProject({production: makeEnv('production'), staging: makeEnv('staging')}, {pinned: true})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    const lines = log.mock.calls.map((call) => call[0])
    expect(lines[lines.indexOf('Environments: production, staging') + 1]).toBe('')
  })
})
