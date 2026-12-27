import {confirm} from '@inquirer/prompts'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {ApiClient} from '../../../src/adapters/cloud/api-client.js'
import Link from '../../../src/commands/project/link.js'
import {authManager} from '../../../src/config/auth.manager.js'
import {configManager} from '../../../src/config/project-config.manager.js'
import {listrInstances, outputsOf, resetListrInstances, titlesOf} from '../../helpers/listr.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeListedEnv, makeListedProject, withoutToken} from '../../helpers/project-fixtures.js'

const {get, post, put} = vi.hoisted(() => ({get: vi.fn(), post: vi.fn(), put: vi.fn()}))

vi.mock('../../../src/adapters/cloud/api-client.js', () => ({
  ApiClient: vi.fn().mockImplementation(function (this: {get: typeof get; post: typeof post; put: typeof put}) {
    this.get = get
    this.post = post
    this.put = put
  }),
}))

vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
}))

// Tests run without a TTY; default to interactive so the confirm-driven flows stay testable,
// and flip to false in the tests that cover the non-interactive policy.
const interactive = vi.hoisted(() => ({value: true}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({
  isInteractive: () => interactive.value,
}))

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../../helpers/listr.js')
  return createListrMock()
})

function make(): Link {
  return new Link([], fakeOclifConfig)
}

// push.ts never reads `project.environments` directly, it calls the separately mocked
// `configManager.listEnvironments(project.id)` instead, so these local wrappers hardcode
// it to `{}` rather than making every call site pass an argument that has no effect.
function project(id: string, name: string, isCurrent = false) {
  return makeListedProject(id, name, {}, isCurrent)
}

function linkedProject(id: string, name: string, apiProjectId: string, isCurrent = false) {
  return {...project(id, name, isCurrent), apiProjectId}
}

describe('project link', () => {
  beforeEach(() => {
    resetListrInstances()
    interactive.value = true
    vi.mocked(ApiClient).mockClear()
    get.mockReset().mockResolvedValue([])
    post.mockReset()
    put.mockReset()
    vi.mocked(confirm).mockReset()
    vi.spyOn(authManager, 'getAuth').mockReturnValue({email: 'a@b.com', savedAt: '2024-01-01', token: 'jwt-token'})
  })

  it('links to an existing match without prompting in a non-interactive terminal, and logs the decision', async () => {
    interactive.value = false
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'Acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    get.mockResolvedValue([{environments: [], id: 'api-project-1', name: 'Acme', slug: 'acme'}])
    const setProjectApiId = vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Assuming yes (link)'))
    expect(setProjectApiId).toHaveBeenCalledWith('id-acme', 'api-project-1')
  })

  it('links to an existing match without prompting when --yes is passed', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'Acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    get.mockResolvedValue([{environments: [], id: 'api-project-1', name: 'Acme', slug: 'acme'}])
    const setProjectApiId = vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = new Link(['--yes'], fakeOclifConfig)
    silenceLogs(cmd)
    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(setProjectApiId).toHaveBeenCalledWith('id-acme', 'api-project-1')
  })

  it('errors when not logged in', async () => {
    vi.spyOn(authManager, 'getAuth').mockReturnValue(null)
    const cmd = make()
    silenceLogs(cmd)

    await expect(cmd.run()).rejects.toThrow('Not logged in')
    expect(ApiClient).not.toHaveBeenCalled()
  })

  it('logs and returns when no projects are configured', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([])
    const cmd = make()
    const {log} = silenceLogs(cmd)

    await cmd.run()

    expect(log).toHaveBeenCalledWith('No projects configured. Run `lps project config` first.')
  })

  describe('bringing down what the machine config lacks', () => {
    const apiEnv = {createdAt: '2026-01-01T00:00:00.000Z', id: 'api-env-9', name: 'production', url: 'https://beta.com'}

    it('imports a cloud project missing locally without prompting, and reminds about the app password', async () => {
      vi.spyOn(configManager, 'listProjects').mockReturnValue([])
      get.mockResolvedValue([
        {createdAt: '2026-01-01T00:00:00.000Z', environments: [apiEnv], id: 'api-project-9', name: 'beta', slug: 'beta'},
      ])
      const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})
      vi.spyOn(configManager, 'createProjectId').mockReturnValue('new-id')

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(confirm).not.toHaveBeenCalled()
      expect(setProject).toHaveBeenCalledWith('new-id', {
        addedAt: '2026-01-01T00:00:00.000Z',
        apiProjectId: 'api-project-9',
        environments: {
          production: {
            addedAt: '2026-01-01T00:00:00.000Z',
            apiEnvironmentId: 'api-env-9',
            name: 'production',
            type: 'production',
            url: 'https://beta.com',
          },
        },
        name: 'beta',
      })
      expect(post).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith('\n✓ Brought down 1 project, 1 environment from Loopress')
      expect(log).toHaveBeenCalledWith(expect.stringContaining('lps project config'))
    })

    it('adds a cloud environment missing from an already linked project', async () => {
      vi.spyOn(configManager, 'listProjects').mockReturnValue([linkedProject('id-beta', 'beta', 'api-project-9', true)])
      vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
      get.mockResolvedValue([
        {createdAt: '2026-01-01T00:00:00.000Z', environments: [apiEnv], id: 'api-project-9', name: 'beta', slug: 'beta'},
      ])
      const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(setProject).toHaveBeenCalledWith(
        'id-beta',
        expect.objectContaining({apiProjectId: 'api-project-9', environments: {production: expect.objectContaining({apiEnvironmentId: 'api-env-9'})}}),
      )
      expect(log).toHaveBeenCalledWith('\n✓ Brought down 0 projects, 1 environment from Loopress')
    })

    it('leaves a cloud project matching an unlinked local one to the link step', async () => {
      interactive.value = false
      vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'Acme', true)])
      vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
      get.mockResolvedValue([{environments: [], id: 'api-project-1', name: 'Acme', slug: 'acme'}])
      const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})
      vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

      const cmd = make()
      silenceLogs(cmd)
      await cmd.run()

      expect(setProject).not.toHaveBeenCalled()
    })

    it('does not bring anything down when linking a single project', async () => {
      vi.spyOn(configManager, 'listProjects').mockReturnValue([linkedProject('id-acme', 'acme', 'api-project-1', true)])
      vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
      get.mockResolvedValue([
        {createdAt: '2026-01-01T00:00:00.000Z', environments: [apiEnv], id: 'api-project-9', name: 'beta', slug: 'beta'},
      ])
      const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

      const cmd = make()
      silenceLogs(cmd)
      await cmd.linkProjects('id-acme')

      expect(setProject).not.toHaveBeenCalled()
    })

    it('prints nothing to do when both sides are already in sync', async () => {
      vi.spyOn(configManager, 'listProjects').mockReturnValue([linkedProject('id-acme', 'acme', 'api-project-1', true)])
      vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
      get.mockResolvedValue([{environments: [], id: 'api-project-1', name: 'acme', slug: 'acme'}])
      const setProject = vi.spyOn(configManager, 'setProject').mockImplementation(() => {})

      const cmd = make()
      const {log} = silenceLogs(cmd)
      await cmd.run()

      expect(setProject).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith('Nothing to do: the machine config and Loopress are in sync.')
    })
  })

  it('creates the project and environment on the API when not yet pushed, and persists the returned ids', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), appPassword: 'admin:app-pass'},
    ])
    post.mockResolvedValueOnce({id: 'api-project-1'}).mockResolvedValueOnce({id: 'api-env-1'})
    const setProjectApiId = vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})
    const setEnvironmentApiId = vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(get).toHaveBeenCalledWith('projects')
    expect(confirm).not.toHaveBeenCalled()
    expect(post).toHaveBeenNthCalledWith(1, 'projects', {name: 'acme'})
    expect(post).toHaveBeenNthCalledWith(2, 'projects/api-project-1/environments', {
      name: 'production',
      type: 'production',
      url: 'https://acme.com',
    })
    expect(put).not.toHaveBeenCalled()
    expect(setProjectApiId).toHaveBeenCalledWith('id-acme', 'api-project-1')
    expect(setEnvironmentApiId).toHaveBeenCalledWith('id-acme', 'production', 'api-env-1')
    expect(log).toHaveBeenCalledWith('\n✓ Linked 1 project, 1 environment on Loopress')
  })

  it('reuses existing api ids and sends nothing when already linked', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), apiEnvironmentId: 'api-env-1', appPassword: 'admin:pass'},
    ])

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(post).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })


  it('continues pushing other projects when one project fails to push', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      project('id-acme', 'acme', true),
      project('id-beta', 'beta'),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    post.mockRejectedValueOnce(new Error('Free plan is limited to 3 projects.')).mockResolvedValueOnce({id: 'api-project-2'})
    const setProjectApiId = vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await expect(cmd.run()).rejects.toThrow('Could not link 1 project on Loopress')

    expect(setProjectApiId).not.toHaveBeenCalledWith('id-acme', expect.anything())
    expect(setProjectApiId).toHaveBeenCalledWith('id-beta', 'api-project-2')
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('✓ Linked'))
  })

  it('sends the type of an environment whose name is not a type', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([linkedProject('id-acme', 'acme', 'api-project-1', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), name: 'live'},
    ])
    post.mockResolvedValueOnce({id: 'api-env-1'})
    vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(post).toHaveBeenCalledWith('projects/api-project-1/environments', {
      name: 'live',
      type: 'production',
      url: 'https://acme.com',
    })
  })

  it('links the next environment when one is refused, then fails', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([linkedProject('id-acme', 'acme', 'api-project-1', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      makeListedEnv('staging', 'https://staging.acme.com'),
      makeListedEnv('production', 'https://acme.com'),
    ])
    post.mockRejectedValueOnce(new Error('refused')).mockResolvedValueOnce({id: 'api-env-2'})
    const setEnvironmentApiId = vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await expect(cmd.run()).rejects.toThrow('Could not link 1 environment on Loopress')

    expect(setEnvironmentApiId).toHaveBeenCalledExactlyOnceWith('id-acme', 'production', 'api-env-2')
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('✓ Linked'))
  })


  it('offers to link when a project with the same slug already exists on the API, and links when confirmed', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'Acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    get.mockResolvedValue([{environments: [], id: 'api-project-1', name: 'Acme', slug: 'acme'}])
    vi.mocked(confirm).mockResolvedValueOnce(true)
    const setProjectApiId = vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(confirm).toHaveBeenCalledWith({
      default: true,
      message: expect.stringContaining('A project named "Acme" already exists'),
    })
    expect(post).not.toHaveBeenCalledWith('projects', expect.anything())
    expect(setProjectApiId).toHaveBeenCalledWith('id-acme', 'api-project-1')
    expect(log).toHaveBeenCalledWith('\n✓ Linked 1 project, 0 environments on Loopress')
  })

  it('creates a new project when the user declines linking to an existing match', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'Acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    get.mockResolvedValue([{environments: [], id: 'api-project-1', name: 'Acme', slug: 'acme'}])
    vi.mocked(confirm).mockResolvedValueOnce(false)
    post.mockResolvedValueOnce({id: 'api-project-2'})
    const setProjectApiId = vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(post).toHaveBeenCalledWith('projects', {name: 'Acme'})
    expect(setProjectApiId).toHaveBeenCalledWith('id-acme', 'api-project-2')
  })

  it('links a local environment to an existing API environment when confirmed, skipping creation', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'Acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), appPassword: 'admin:pass'},
    ])
    get.mockResolvedValue([
      {environments: [{id: 'api-env-1', name: 'production'}], id: 'api-project-1', name: 'Acme', slug: 'acme'},
    ])
    vi.mocked(confirm).mockResolvedValueOnce(true)
    const setEnvironmentApiId = vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(post).not.toHaveBeenCalled()
    expect(setEnvironmentApiId).toHaveBeenCalledWith('id-acme', 'production', 'api-env-1')
    expect(put).not.toHaveBeenCalled()
  })

  it('falls back to an empty list and warns when fetching existing projects fails', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    get.mockRejectedValueOnce(new Error('network down'))
    post.mockResolvedValueOnce({id: 'api-project-1'})
    vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = make()
    const {warn} = silenceLogs(cmd)
    await cmd.run()

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not fetch existing projects'))
    expect(post).toHaveBeenCalledWith('projects', {name: 'acme'})
  })

  it('titles and reports the project Listr task as "Create" when creating, and "Created on the API" once applied', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    post.mockResolvedValueOnce({id: 'api-project-1'})
    vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(titlesOf(0)).toEqual(['Create project "acme" on the API'])
    expect(outputsOf(0)).toEqual(['Created on the API'])
  })

  it('titles and reports the project Listr task as "Link" when linking to an existing match', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'Acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    get.mockResolvedValue([{environments: [], id: 'api-project-1', name: 'Acme', slug: 'acme'}])
    vi.mocked(confirm).mockResolvedValueOnce(true)
    vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(titlesOf(0)).toEqual(['Link project "Acme" to the API'])
    expect(outputsOf(0)).toEqual(['Linked to the API'])
  })

  it('declines linking an environment to an existing match and creates a new one instead', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'Acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), appPassword: 'admin:pass'},
    ])
    get.mockResolvedValue([
      {environments: [{id: 'api-env-1', name: 'production'}], id: 'api-project-1', name: 'Acme', slug: 'acme'},
    ])
    vi.mocked(confirm).mockResolvedValueOnce(false)
    post.mockResolvedValueOnce({id: 'api-env-2'})
    const setEnvironmentApiId = vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(post).toHaveBeenCalledWith('projects/api-project-1/environments', {
      name: 'production',
      type: 'production',
      url: 'https://acme.com',
    })
    expect(setEnvironmentApiId).toHaveBeenCalledWith('id-acme', 'production', 'api-env-2')
  })

  it('titles and reports the environment Listr task as "Create" when creating, and "Created on the API" once applied', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([makeListedEnv('production', 'https://acme.com')])
    post.mockResolvedValueOnce({id: 'api-env-1'})
    vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(titlesOf(0)).toEqual(['Create environment "production" on "acme"'])
    expect(outputsOf(0)).toEqual(['Created on the API'])
  })

  it('titles and reports the environment Listr task as "Link" when linking to an existing match', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'Acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([makeListedEnv('production', 'https://acme.com')])
    get.mockResolvedValue([
      {environments: [{id: 'api-env-1', name: 'production'}], id: 'api-project-1', name: 'Acme', slug: 'acme'},
    ])
    vi.mocked(confirm).mockResolvedValueOnce(true)
    vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(titlesOf(0)).toEqual(['Link environment "production" on "Acme"'])
    expect(outputsOf(0)).toEqual(['Linked to the API'])
  })

  it('pushes multiple projects and environments needing work, pluralizing the summary correctly', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      project('id-acme', 'acme', true),
      project('id-beta', 'beta'),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockImplementation((projectId: string) =>
      projectId === 'id-acme'
        ? [{...makeListedEnv('production', 'https://acme.com'), appPassword: 'admin:pass'}]
        : [{...makeListedEnv('staging', 'https://beta.com'), appPassword: 'admin:pass'}],
    )
    post
      .mockResolvedValueOnce({id: 'api-project-1'})
      .mockResolvedValueOnce({id: 'api-env-1'})
      .mockResolvedValueOnce({id: 'api-project-2'})
      .mockResolvedValueOnce({id: 'api-env-2'})
    vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})
    vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(log).toHaveBeenCalledWith(expect.stringContaining('Linked 2 projects, 2 environments'))
  })

  it('continues applying other environments when one environment fails to push, and reports the failure output', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      makeListedEnv('production', 'https://acme.com'),
      makeListedEnv('staging', 'https://staging.acme.com'),
    ])
    post.mockRejectedValueOnce(new Error('quota exceeded')).mockResolvedValueOnce({id: 'api-env-2'})
    const setEnvironmentApiId = vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await expect(cmd.run()).rejects.toThrow('Could not link 1 environment on Loopress')

    expect(setEnvironmentApiId).toHaveBeenCalledTimes(1)
    expect(setEnvironmentApiId).toHaveBeenCalledWith('id-acme', 'staging', 'api-env-2')
    expect(outputsOf(0)).toEqual(['Failed to link "production": quota exceeded', 'Created on the API'])
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('✓ Linked'))
  })


  it('does not construct a project or environment Listr when everything is already pushed', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      withoutToken({...makeListedEnv('production', 'https://acme.com'), apiEnvironmentId: 'api-env-1'}),
    ])

    const cmd = make()
    const {log} = silenceLogs(cmd)
    await cmd.run()

    expect(listrInstances).toHaveLength(0)
    expect(log).toHaveBeenCalledWith('Nothing to do: the machine config and Loopress are in sync.')
  })

  it('throws and reports the failure when the API creates a project without returning an id', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    post.mockResolvedValueOnce({})

    const cmd = make()
    silenceLogs(cmd)
    await expect(cmd.run()).rejects.toThrow('Could not link 1 project on Loopress')

    expect(outputsOf(0)).toEqual(['Failed to link project "acme": No API project id resolved for "acme" (action: create)'])
  })

  it('throws and reports the failure when the API creates an environment without returning an id', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), appPassword: 'admin:pass'},
    ])
    post.mockResolvedValueOnce({})

    const cmd = make()
    silenceLogs(cmd)
    await expect(cmd.run()).rejects.toThrow('Could not link 1 environment on Loopress')

    expect(outputsOf(0)).toEqual([
      'Failed to link "production": No API environment id resolved for "production" (action: create)',
    ])
  })

  it('does not upgrade a new project\'s environment plan to synced even if it already carries an api environment id', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), apiEnvironmentId: 'stale-env-id', appPassword: 'admin:pass'},
    ])
    post.mockResolvedValueOnce({id: 'api-project-1'}).mockResolvedValueOnce({id: 'api-env-1'})
    vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})
    vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(titlesOf(1)).toEqual(['Create environment "production" on "acme"'])
  })

  it('creates an environment without prompting when no API environment shares its name', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), appPassword: 'admin:pass'},
    ])
    get.mockResolvedValue([
      {environments: [{id: 'api-env-1', name: 'staging'}], id: 'api-project-1', name: 'acme', slug: 'acme'},
    ])
    post.mockResolvedValueOnce({id: 'api-env-2'})
    vi.spyOn(configManager, 'setEnvironmentApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(titlesOf(0)).toEqual(['Create environment "production" on "acme"'])
  })

  it('creates a new project without prompting when no existing project shares its slug', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([])
    get.mockResolvedValue([{environments: [], id: 'api-project-other', name: 'Other', slug: 'other'}])
    post.mockResolvedValueOnce({id: 'api-project-1'})
    vi.spyOn(configManager, 'setProjectApiId').mockImplementation(() => {})

    const cmd = make()
    silenceLogs(cmd)
    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith('projects', {name: 'acme'})
  })

  it('does not attempt to link or create environments for a project that failed to get an api id', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([project('id-acme', 'acme', true)])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), appPassword: 'admin:pass'},
    ])
    post.mockRejectedValueOnce(new Error('Free plan is limited to 3 projects.'))

    const cmd = make()
    silenceLogs(cmd)
    await expect(cmd.run()).rejects.toThrow('Could not link 1 project on Loopress')

    expect(listrInstances).toHaveLength(1)
    expect(put).not.toHaveBeenCalled()
  })

  it('never calls a credentials route, even for environments created on the API', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      linkedProject('id-acme', 'acme', 'api-project-1', true),
    ])
    vi.spyOn(configManager, 'listEnvironments').mockReturnValue([
      {...makeListedEnv('production', 'https://acme.com'), appPassword: 'admin:pass'},
      {...makeListedEnv('staging', 'https://staging.acme.com'), appPassword: 'admin:pass'},
    ])
    post.mockRejectedValueOnce(new Error('quota exceeded')).mockResolvedValueOnce({id: 'api-env-2'})

    const cmd = make()
    silenceLogs(cmd)
    await expect(cmd.run()).rejects.toThrow('Could not link 1 environment on Loopress')

    expect(put).not.toHaveBeenCalled()
  })
})
