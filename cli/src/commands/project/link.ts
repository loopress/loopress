import {confirm} from '@inquirer/prompts'
import {Command} from '@oclif/core'
import {Listr} from 'listr2'
import pMap from 'p-map'

import type {EnvironmentConfig, ProjectConfig} from '../../types/config.js'

import {ApiClient} from '../../adapters/cloud/api-client.js'
import {isInteractive} from '../../adapters/prompts/interactive.js'
import {authManager} from '../../config/auth.manager.js'
import {configManager} from '../../config/project-config.manager.js'
import {LoopressCommand} from '../../core/base.js'
import {withoutSpinner} from '../../render/spinner.js'
import {isEnvironmentType} from '../../types/environment-type.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'
import {toSlug} from '../../utils/to-slug.js'

type ApiEnvironment = {
  createdAt: string
  id: string
  name: string
  type?: string
  url: string
}

type ApiProject = {
  createdAt: string
  environments: ApiEnvironment[]
  id: string
  name: string
  slug: string
}

// `action` records what confirm()-driven planning already decided, before any network call is
// made: 'synced' means nothing to do, 'link' just needs a local config write, 'create' needs a
// POST. Splitting planning (interactive) from execution (Listr) is what lets confirm() prompts
// run to completion before the Listr renderer takes over the terminal.
type EnvPlan = {
  action: 'create' | 'link' | 'synced'
  apiEnvironmentId?: string
  env: EnvironmentConfig
  projectId: string
}

type ProjectPlan = {
  action: 'create' | 'link' | 'synced'
  apiProjectId?: string
  project: ProjectConfig & {id: string}
}

// The API's environment name is still one of the three types until it stores a type of its own.
function importedType(env: ApiEnvironment): EnvironmentConfig['type'] | undefined {
  return [env.type, env.name].find((candidate) => isEnvironmentType(candidate))
}

export default class Link extends Command {
  static override description = 'Sync projects and environments between this machine and Loopress'
  static override examples = ['$ lps project link']
  static override flags = {
    ...LoopressCommand.yesFlag,
  }

  private yes = false

  // Also used by `lps project config` to link the project it just configured, alone.
  async linkProjects(onlyProjectId?: string): Promise<void> {
    const token = authManager.getAuth()?.token
    if (!token) {
      this.error('Not logged in. Run `lps login` first.')
    }

    const api = new ApiClient(token)
    const apiProjects = await this.fetchApiProjects(api)

    // Only a full link brings projects down: `lps project config` links the one project it just configured.
    const imported = onlyProjectId === undefined ? this.importMissing(apiProjects) : {environments: 0, projects: 0}
    if (imported.projects + imported.environments > 0) {
      this.log(
        `\n✓ Brought down ${pluralize(imported.projects, 'project')}, ${pluralize(imported.environments, 'environment')} from Loopress`,
      )
      this.log('Imported environments hold no app password, Loopress stores none. Run `lps project config` for each one.')
    }

    const projects = configManager.listProjects().filter((project) => onlyProjectId === undefined || project.id === onlyProjectId)
    if (projects.length === 0) {
      if (imported.projects === 0) this.log('No projects configured. Run `lps project config` first.')
      return
    }

    const {envPlansByProject, projectPlans} = await this.planAll(projects, apiProjects)

    let projectCount = projectPlans.filter((plan) => plan.action === 'synced').length
    let environmentCount = envPlansByProject.values().reduce((count, plans) => count + plans.filter((plan) => plan.action === 'synced').length, 0)

    const projectsNeedingWork = projectPlans.filter((plan) => plan.action !== 'synced')
    const hasUpWork = projectsNeedingWork.length > 0 || envPlansByProject.values().some((plans) => plans.some((plan) => plan.action !== 'synced'))
    if (!hasUpWork && imported.projects + imported.environments === 0) {
      this.log('Nothing to do: the machine config and Loopress are in sync.')
      return
    }

    const linkedProjects = await this.applyProjectPlans(api, projectsNeedingWork)
    projectCount += linkedProjects

    const envsNeedingWork = this.collectEnvsNeedingWork(projectPlans, envPlansByProject)
    const linkedEnvironments = await this.applyEnvironmentPlans(api, envsNeedingWork)
    environmentCount += linkedEnvironments

    const failures = [
      {count: projectsNeedingWork.length - linkedProjects, noun: 'project'},
      {count: envsNeedingWork.length - linkedEnvironments, noun: 'environment'},
    ].filter(({count}) => count > 0)

    if (hasUpWork && failures.length === 0) {
      this.log(
        `\n✓ Linked ${pluralize(projectCount, 'project')}, ${pluralize(environmentCount, 'environment')} on Loopress`,
      )
    }

    // Projects linked above can now receive the cloud environments the machine config lacks.
    if (onlyProjectId === undefined) {
      const late = this.importMissing(apiProjects)
      if (late.environments > 0) {
        this.log(`\n✓ Brought down ${pluralize(late.environments, 'environment')} from Loopress`)
        this.log('Imported environments hold no app password, Loopress stores none. Run `lps project config` for each one.')
      }
    }

    // Raised last, so that one refusal neither stops the others nor leaves a success as the last line.
    if (failures.length > 0) {
      this.error(
        `Could not link ${failures.map(({count, noun}) => pluralize(count, noun)).join(', ')} on Loopress, see the errors above.`,
      )
    }
  }

  async run(): Promise<void> {
    const {flags} = await this.parse(Link)
    this.yes = flags.yes

    await this.linkProjects()
  }

  private async applyEnvironment(
    api: ApiClient,
    apiProjectId: string,
    envPlan: EnvPlan,
    task?: {output: string},
  ): Promise<void> {
    try {
      if (envPlan.action === 'create') {
        const created = await api.post<ApiEnvironment>(`projects/${apiProjectId}/environments`, {
          name: envPlan.env.name,
          type: envPlan.env.type,
          url: envPlan.env.url,
        })
        envPlan.apiEnvironmentId = created.id
      }

      if (!envPlan.apiEnvironmentId) {
        throw new Error(`No API environment id resolved for "${envPlan.env.name}" (action: ${envPlan.action})`)
      }

      configManager.setEnvironmentApiId(envPlan.projectId, envPlan.env.name, envPlan.apiEnvironmentId)
      if (task) task.output = envPlan.action === 'create' ? 'Created on the API' : 'Linked to the API'
    } catch (error) {
      const message = `Failed to link "${envPlan.env.name}": ${errorMessage(error)}`
      if (task) task.output = message
      throw error
    }
  }

  private async applyEnvironmentPlans(
    api: ApiClient,
    envsNeedingWork: Array<{apiProjectId: string; envPlan: EnvPlan; projectName: string}>,
  ): Promise<number> {
    if (envsNeedingWork.length === 0) return 0

    let count = 0
    await withoutSpinner(async () => {
      await new Listr(
        envsNeedingWork.map(({apiProjectId, envPlan, projectName}) => ({
          task: async (_ctx, task) => {
            await this.applyEnvironment(api, apiProjectId, envPlan, task)
            count++
          },
          title:
            envPlan.action === 'create'
              ? `Create environment "${envPlan.env.name}" on "${projectName}"`
              : `Link environment "${envPlan.env.name}" on "${projectName}"`,
        })),
        {concurrent: false, exitOnError: false},
      ).run()
    })

    return count
  }

  private async applyProject(api: ApiClient, plan: ProjectPlan, task?: {output: string}): Promise<void> {
    try {
      if (plan.action === 'create') {
        const created = await api.post<ApiProject>('projects', {name: plan.project.name})
        plan.apiProjectId = created.id
      }

      if (!plan.apiProjectId) {
        throw new Error(`No API project id resolved for "${plan.project.name}" (action: ${plan.action})`)
      }

      configManager.setProjectApiId(plan.project.id, plan.apiProjectId)
      if (task) task.output = plan.action === 'create' ? 'Created on the API' : 'Linked to the API'
    } catch (error) {
      const message = `Failed to link project "${plan.project.name}": ${errorMessage(error)}`
      if (task) task.output = message
      throw error
    }
  }

  private async applyProjectPlans(api: ApiClient, projectsNeedingWork: ProjectPlan[]): Promise<number> {
    if (projectsNeedingWork.length === 0) return 0

    let count = 0
    await withoutSpinner(async () => {
      await new Listr(
        projectsNeedingWork.map((plan) => ({
          task: async (_ctx, task) => {
            await this.applyProject(api, plan, task)
            count++
          },
          title:
            plan.action === 'create'
              ? `Create project "${plan.project.name}" on the API`
              : `Link project "${plan.project.name}" to the API`,
        })),
        {concurrent: false, exitOnError: false},
      ).run()
    })

    return count
  }

  private collectEnvsNeedingWork(
    projectPlans: ProjectPlan[],
    envPlansByProject: Map<string, EnvPlan[]>,
  ): Array<{apiProjectId: string; envPlan: EnvPlan; projectName: string}> {
    return projectPlans
      .filter((plan): plan is ProjectPlan & {apiProjectId: string} => Boolean(plan.apiProjectId))
      .flatMap((plan) =>
        (envPlansByProject.get(plan.project.id) ?? [])
          .filter((envPlan) => envPlan.action !== 'synced')
          .map((envPlan) => ({apiProjectId: plan.apiProjectId, envPlan, projectName: plan.project.name})),
      )
  }

  // Linking to the existing match is the safe default: outside a TTY (or with --yes) it is
  // taken without prompting, and logged, so CI runs never mint duplicate projects.
  private confirmLink(message: string): Promise<boolean> {
    if (this.yes || !isInteractive()) {
      this.log(`${message} Assuming yes (link).`)
      return Promise.resolve(true)
    }

    return confirm({default: true, message})
  }

  private async fetchApiProjects(api: ApiClient): Promise<ApiProject[]> {
    try {
      return await api.get<ApiProject[]>('projects')
    } catch (error) {
      this.warn(`Could not fetch existing projects from the API, will create everything as new: ${errorMessage(error)}`)
      return []
    }
  }

  // Brings down what Loopress has and the machine config lacks. A cloud project or environment
  // that matches a local one by name is left to the planning step, which links it (and asks first).
  private importMissing(apiProjects: ApiProject[]): {environments: number; projects: number} {
    const local = configManager.listProjects()
    const unlinkedSlugs = new Set(local.filter((project) => !project.apiProjectId).map((project) => toSlug(project.name)))
    let projects = 0
    let environments = 0

    for (const apiProject of apiProjects) {
      const existing = local.find((project) => project.apiProjectId === apiProject.id)
      if (!existing && unlinkedSlugs.has(apiProject.slug)) continue

      const knownEnvs = existing?.environments ?? {}
      const linkedIds = new Set(Object.values(knownEnvs).map((env) => env.apiEnvironmentId))
      const knownNames = new Set(Object.keys(knownEnvs))
      const missing = apiProject.environments.filter(
        (env) => !linkedIds.has(env.id) && !knownNames.has(env.name) && importedType(env) !== undefined,
      )
      if (existing && missing.length === 0) continue

      const environmentsConfig: Record<string, EnvironmentConfig> = {...knownEnvs}
      for (const env of missing) {
        environmentsConfig[env.name] = {
          addedAt: env.createdAt,
          apiEnvironmentId: env.id,
          name: env.name,
          type: importedType(env) ?? 'production',
          url: env.url,
        }
      }

      configManager.setProject(existing?.id ?? configManager.createProjectId(apiProject.name), {
        addedAt: existing?.addedAt ?? apiProject.createdAt,
        apiProjectId: apiProject.id,
        environments: environmentsConfig,
        name: existing?.name ?? apiProject.name,
      })
      if (!existing) projects++
      environments += missing.length
    }

    return {environments, projects}
  }

  private async planAll(
    projects: Array<ProjectConfig & {id: string}>,
    apiProjects: ApiProject[],
  ): Promise<{envPlansByProject: Map<string, EnvPlan[]>; projectPlans: ProjectPlan[]}> {
    const claimedProjectIds = new Set<string>()
    const envPlansByProject = new Map<string, EnvPlan[]>()

    // One project, then one environment, at a time: each may prompt, and claims what the next can no longer take.
    const projectPlans = await pMap(projects, async (project) => {
      const plan = await this.planProject(project, apiProjects, claimedProjectIds)

      const apiProject = plan.apiProjectId ? apiProjects.find((candidate) => candidate.id === plan.apiProjectId) : undefined
      const claimedEnvironmentIds = new Set<string>()
      const envPlans = await pMap(configManager.listEnvironments(project.id), async (env): Promise<EnvPlan> =>
        plan.action === 'create'
          ? {action: 'create', env, projectId: project.id}
          : this.planEnvironment(env, project.id, apiProject, claimedEnvironmentIds),
      {concurrency: 1})

      envPlansByProject.set(project.id, envPlans)
      return plan
    }, {concurrency: 1})

    return {envPlansByProject, projectPlans}
  }

  private async planEnvironment(
    env: EnvironmentConfig,
    projectId: string,
    apiProject: ApiProject | undefined,
    claimedEnvironmentIds: Set<string>,
  ): Promise<EnvPlan> {
    if (env.apiEnvironmentId) {
      claimedEnvironmentIds.add(env.apiEnvironmentId)
      return {action: 'synced', apiEnvironmentId: env.apiEnvironmentId, env, projectId}
    }

    const match = apiProject?.environments.find(
      (candidate) => candidate.name === env.name && !claimedEnvironmentIds.has(candidate.id),
    )

    if (match) {
      const isLink = await this.confirmLink(
        `Environment "${env.name}" already exists on "${apiProject?.name}". Link to it instead of creating a new one?`,
      )

      if (isLink) {
        claimedEnvironmentIds.add(match.id)
        return {action: 'link', apiEnvironmentId: match.id, env, projectId}
      }
    }

    return {action: 'create', env, projectId}
  }

  private async planProject(
    project: ProjectConfig & {id: string},
    apiProjects: ApiProject[],
    claimedProjectIds: Set<string>,
  ): Promise<ProjectPlan> {
    if (project.apiProjectId) {
      claimedProjectIds.add(project.apiProjectId)
      return {action: 'synced', apiProjectId: project.apiProjectId, project}
    }

    const slug = toSlug(project.name)
    const match = apiProjects.find((candidate) => candidate.slug === slug && !claimedProjectIds.has(candidate.id))

    if (match) {
      const isLink = await this.confirmLink(
        `A project named "${project.name}" already exists on Loopress. Link to it instead of creating a new one?`,
      )

      if (isLink) {
        claimedProjectIds.add(match.id)
        return {action: 'link', apiProjectId: match.id, project}
      }
    }

    return {action: 'create', project}
  }
}
