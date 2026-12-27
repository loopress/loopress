import {confirm} from '@inquirer/prompts'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import Link from '../../../src/commands/project/link.js'
import {authManager} from '../../../src/config/auth.manager.js'
import {configManager} from '../../../src/config/project-config.manager.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {listrInstances, resetListrInstances} from '../../helpers/listr.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'

// The same command as link.test.ts, against a real machine config in a temporary directory: an
// import, a link and the late import see each other's writes.

const {get, post} = vi.hoisted(() => ({get: vi.fn(), post: vi.fn()}))

vi.mock('../../../src/adapters/cloud/api-client.js', () => ({
  ApiClient: vi.fn().mockImplementation(function (this: {get: typeof get; post: typeof post}) {
    this.get = get
    this.post = post
  }),
}))
vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))
const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))
vi.mock('listr2', async () => {
  const {createListrMock} = await import('../../helpers/listr.js')
  return createListrMock()
})

const ADDED = '2026-01-01T00:00:00.000Z'
const REMINDER = 'Imported environments hold no app password, Loopress stores none. Run `lps project config` for each one.'

function env(name: string, url: string, apiEnvironmentId?: string): EnvironmentConfig {
  return {addedAt: ADDED, name, type: 'production', url, ...(apiEnvironmentId && {apiEnvironmentId})}
}

function apiEnv(id: string, name: string, type?: string) {
  return {createdAt: ADDED, id, name, url: `https://${id}.test`, ...(type && {type})}
}

function apiProject(id: string, name: string, environments: Array<ReturnType<typeof apiEnv>> = []) {
  return {createdAt: ADDED, environments, id, name, slug: name.toLowerCase()}
}

function seed(id: string, name: string, environments: EnvironmentConfig[], apiProjectId?: string): void {
  configManager.setProject(id, {
    addedAt: ADDED,
    environments: Object.fromEntries(environments.map((e) => [e.name, e])),
    name,
    ...(apiProjectId && {apiProjectId}),
  })
}

function projectsById() {
  return Object.fromEntries(configManager.listProjects().map((p) => [p.id, p]))
}

describe('project link against a real machine config', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-link-'))
    ;(configManager as unknown as {configDir: string | undefined}).configDir = dir
    resetListrInstances()
    interactive.value = false
    get.mockReset().mockResolvedValue([])
    post.mockReset().mockImplementation(async (path: string, body: {name: string}) => ({id: `new-${path.split('/').at(-1)}-${body.name}`}))
    vi.mocked(confirm).mockReset()
    vi.spyOn(authManager, 'getAuth').mockReturnValue({email: 'a@b.com', savedAt: '2024-01-01', token: 'jwt'})
  })

  afterEach(() => {
    ;(configManager as unknown as {configDir: string | undefined}).configDir = undefined
    rmSync(dir, {force: true, recursive: true})
  })

  it('brings down, links, then brings down what the link made reachable', async () => {
    seed('acme', 'acme', [env('production', 'https://acme.com')])
    get.mockResolvedValue([
      apiProject('api-acme', 'acme', [apiEnv('api-acme-prod', 'production'), apiEnv('api-acme-staging', 'staging')]),
      apiProject('api-beta', 'beta', [apiEnv('api-beta-prod', 'production'), apiEnv('api-beta-pre', 'preprod', 'staging'), apiEnv('api-beta-qa', 'qa')]),
    ])
    const cmd = new Link([], fakeOclifConfig)
    const {log} = silenceLogs(cmd)

    await cmd.run()

    expect(log.mock.calls).toEqual([
      ['\n✓ Brought down 1 project, 2 environments from Loopress'],
      [REMINDER],
      ['A project named "acme" already exists on Loopress. Link to it instead of creating a new one? Assuming yes (link).'],
      ['Environment "production" already exists on "acme". Link to it instead of creating a new one? Assuming yes (link).'],
      ['\n✓ Linked 2 projects, 3 environments on Loopress'],
      ['\n✓ Brought down 1 environment from Loopress'],
      [REMINDER],
    ])
    expect(post).not.toHaveBeenCalled()
    expect(listrInstances.map((instance) => instance.options)).toEqual([
      {concurrent: false, exitOnError: false},
      {concurrent: false, exitOnError: false},
    ])
    const {acme, beta} = projectsById()
    expect(acme?.apiProjectId).toBe('api-acme')
    expect(acme?.environments).toEqual({
      production: {...env('production', 'https://acme.com'), apiEnvironmentId: 'api-acme-prod'},
      staging: {addedAt: ADDED, apiEnvironmentId: 'api-acme-staging', name: 'staging', type: 'staging', url: 'https://api-acme-staging.test'},
    })
    expect(beta?.environments).toEqual({
      preprod: {addedAt: ADDED, apiEnvironmentId: 'api-beta-pre', name: 'preprod', type: 'staging', url: 'https://api-beta-pre.test'},
      production: {addedAt: ADDED, apiEnvironmentId: 'api-beta-prod', name: 'production', type: 'production', url: 'https://api-beta-prod.test'},
    })
  })

  it('only brings down when nothing else needs work', async () => {
    seed('acme', 'acme', [], 'api-acme')
    get.mockResolvedValue([apiProject('api-acme', 'acme', [apiEnv('api-acme-prod', 'production')])])
    const cmd = new Link([], fakeOclifConfig)
    const {log} = silenceLogs(cmd)

    await cmd.run()

    expect(log.mock.calls).toEqual([['\n✓ Brought down 0 projects, 1 environment from Loopress'], [REMINDER]])
  })

  it('only brings down a whole project, without claiming anything is in sync', async () => {
    get.mockResolvedValue([apiProject('api-beta', 'beta', [apiEnv('api-beta-prod', 'production')])])
    const cmd = new Link([], fakeOclifConfig)
    const {log} = silenceLogs(cmd)

    await cmd.run()

    expect(log.mock.calls).toEqual([['\n✓ Brought down 1 project, 1 environment from Loopress'], [REMINDER]])
  })

  it('never brings down an environment already linked under another name, nor one named like a local one', async () => {
    seed('acme', 'acme', [env('live', 'https://acme.com', 'api-acme-prod'), env('staging', 'https://staging.acme.com')], 'api-acme')
    get.mockResolvedValue([apiProject('api-acme', 'acme', [apiEnv('api-acme-prod', 'production'), apiEnv('api-acme-staging', 'staging')])])
    const cmd = new Link([], fakeOclifConfig)
    silenceLogs(cmd)

    await cmd.run()

    expect(Object.keys(projectsById().acme?.environments ?? {}).toSorted((a, b) => a.localeCompare(b))).toEqual(['live', 'staging'])
    expect(projectsById().acme?.environments.staging?.apiEnvironmentId).toBe('api-acme-staging')
  })

  it('never links an unlinked environment to a cloud environment another local one already holds', async () => {
    seed('acme', 'acme', [env('live', 'https://acme.com', 'api-acme-prod'), env('production', 'https://www.acme.com')], 'api-acme')
    get.mockResolvedValue([apiProject('api-acme', 'acme', [apiEnv('api-acme-prod', 'production')])])
    const cmd = new Link([], fakeOclifConfig)
    silenceLogs(cmd)

    await cmd.run()

    expect(post).toHaveBeenCalledWith('projects/api-acme/environments', {name: 'production', type: 'production', url: 'https://www.acme.com'})
    expect(projectsById().acme?.environments.production?.apiEnvironmentId).toBe('new-environments-production')
  })

  it('never links a project to a cloud project another local one already holds', async () => {
    seed('old', 'Old name', [], 'api-acme')
    seed('acme', 'acme', [])
    get.mockResolvedValue([apiProject('api-acme', 'acme')])
    const cmd = new Link([], fakeOclifConfig)
    silenceLogs(cmd)

    await cmd.run()

    expect(post).toHaveBeenCalledWith('projects', {name: 'acme'})
    expect(projectsById().acme?.apiProjectId).toBe('new-projects-acme')
  })

  it('links only the first of two local projects sharing a slug to the cloud one', async () => {
    seed('a1', 'Acme', [])
    seed('a2', 'acme!', [])
    get.mockResolvedValue([apiProject('api-acme', 'acme')])
    const cmd = new Link([], fakeOclifConfig)
    silenceLogs(cmd)

    await cmd.run()

    expect(projectsById().a1?.apiProjectId).toBe('api-acme')
    expect(projectsById().a2?.apiProjectId).toBe('new-projects-acme!')
  })

  it('brings down a cloud project sharing its slug with a local project that is already linked elsewhere', async () => {
    seed('acme', 'acme', [], 'api-acme-1')
    get.mockResolvedValue([apiProject('api-acme-1', 'acme'), apiProject('api-acme-2', 'acme')])
    const cmd = new Link([], fakeOclifConfig)
    silenceLogs(cmd)

    await cmd.run()

    expect(configManager.listProjects().map((p) => p.apiProjectId)).toEqual(['api-acme-1', 'api-acme-2'])
  })

  it('links an environment of one project even when another project has nothing to do', async () => {
    seed('acme', 'acme', [env('production', 'https://acme.com')], 'api-acme')
    seed('beta', 'beta', [], 'api-beta')
    get.mockResolvedValue([apiProject('api-acme', 'acme'), apiProject('api-beta', 'beta')])
    const cmd = new Link([], fakeOclifConfig)
    const {log} = silenceLogs(cmd)

    await cmd.run()

    expect(log.mock.calls).toEqual([['\n✓ Linked 2 projects, 1 environment on Loopress']])
  })

  describe('one project, for `lps project config`', () => {
    it('plans that project alone and brings nothing down', async () => {
      seed('acme', 'acme', [env('production', 'https://acme.com')])
      seed('beta', 'beta', [env('production', 'https://beta.com')])
      get.mockResolvedValue([apiProject('api-gamma', 'gamma', [apiEnv('api-gamma-prod', 'production')])])
      const cmd = new Link([], fakeOclifConfig)
      const {log} = silenceLogs(cmd)

      await cmd.linkProjects('acme')

      expect(post.mock.calls).toEqual([
        ['projects', {name: 'acme'}],
        ['projects/new-projects-acme/environments', {name: 'production', type: 'production', url: 'https://acme.com'}],
      ])
      expect(log.mock.calls).toEqual([['\n✓ Linked 1 project, 1 environment on Loopress']])
      expect(Object.keys(projectsById())).toEqual(['acme', 'beta'])
    })

    it('says nothing is left to do for a project already linked', async () => {
      seed('acme', 'acme', [], 'api-acme')
      get.mockResolvedValue([apiProject('api-acme', 'acme', [apiEnv('api-acme-prod', 'production')])])
      const cmd = new Link([], fakeOclifConfig)
      const {log} = silenceLogs(cmd)

      await cmd.linkProjects('acme')

      expect(log.mock.calls).toEqual([['Nothing to do: the machine config and Loopress are in sync.']])
    })

    it('asks before linking at a terminal, --yes being off unless passed', async () => {
      interactive.value = true
      vi.mocked(confirm).mockResolvedValue(true)
      seed('acme', 'acme', [])
      get.mockResolvedValue([apiProject('api-acme', 'acme')])
      const cmd = new Link([], fakeOclifConfig)
      silenceLogs(cmd)

      await cmd.linkProjects('acme')

      expect(confirm).toHaveBeenCalledWith({default: true, message: 'A project named "acme" already exists on Loopress. Link to it instead of creating a new one?'})
    })
  })
})
