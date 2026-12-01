import {existsSync, mkdirSync} from 'node:fs'
import {join} from 'node:path'

import {isRecord} from '../lib/narrow.js'
import {LOCAL_ENVIRONMENT_NAME} from '../lib/wp-client.js'
import {type CurrentProjectPointer, type EnvironmentConfig, type LoopressConfig, type ProjectConfig, type TelemetryConfig} from '../types/config.js'
import {toSlug} from '../utils/to-slug.js'
import {readJsonFile, writeJsonFileAtomic} from './json-file.js'

export class ProjectConfigManager {
  private configDir: string | undefined

  constructor(configDir?: string) {
    this.configDir = configDir
  }

  createProjectId(name: string): string {
    const config = this.readConfig()
    const base = toSlug(name, 'project')

    let id = base
    let suffix = 2
    while (Object.hasOwn(config.projects, id)) {
      id = `${base}-${suffix}`
      suffix++
    }

    return id
  }

  ensureConfigDir(): void {
    const dir = this.requireConfigDir()
    if (!existsSync(dir)) {
      mkdirSync(dir, {recursive: true})
    }
  }

  // Looks up a local project already linked to a given API project. Used by `project import` to
  // avoid minting a new local project every time it imports an API project whose local link was
  // lost (e.g. after a reset or partial config corruption), which otherwise accumulates
  // duplicate entries.
  findProjectByApiId(apiProjectId: string): null | (ProjectConfig & {id: string}) {
    const config = this.readConfig()
    for (const [id, project] of Object.entries(config.projects)) {
      if (project.apiProjectId === apiProjectId) return {...project, id}
    }

    return null
  }

  getConfigFilePath(): string {
    return join(this.requireConfigDir(), 'config.json')
  }

  getCurrentProject(): null | (ProjectConfig & {id: string}) {
    const config = this.readConfig()
    if (!config.currentProject) return null
    const project = config.projects[config.currentProject.id]
    if (!project) return null
    return {...project, id: config.currentProject.id}
  }

  // The environment a command targets without --env: "local" when the project has one (where
  // you work, so it's the safe default), otherwise its only environment. Null when the project
  // has several remote ones and no local: the user must say which one with --env, since a
  // remembered choice is exactly the hidden state that sends a push to the wrong site.
  getDefaultEnvironment(projectId: string): EnvironmentConfig | null {
    const environments = this.getProject(projectId)?.environments ?? {}
    if (Object.hasOwn(environments, LOCAL_ENVIRONMENT_NAME)) return environments[LOCAL_ENVIRONMENT_NAME] ?? null
    const [only, ...others] = Object.values(environments)
    return others.length === 0 ? (only ?? null) : null
  }

  getEnvironment(projectId: string, envName: string): EnvironmentConfig | null {
    const project = this.getProject(projectId)
    if (!project) return null
    return project.environments[envName] ?? null
  }

  getProject(id: string): null | ProjectConfig {
    const config = this.readConfig()
    return config.projects[id] ?? null
  }

  // null: never asked. true: the user said yes. false: the user said no.
  getTelemetryConsent(): boolean | null {
    const {telemetry} = this.readConfig()
    return telemetry ? !telemetry.disabled : null
  }

  listEnvironments(projectId: string): Array<EnvironmentConfig & {isDefault: boolean}> {
    const project = this.getProject(projectId)
    if (!project) return []
    const defaultEnv = this.getDefaultEnvironment(projectId)
    return Object.values(project.environments).map((env) => ({...env, isDefault: env.name === defaultEnv?.name}))
  }

  listProjects(): Array<ProjectConfig & {id: string; isCurrent: boolean}> {
    const config = this.readConfig()
    return Object.entries(config.projects).map(([id, project]) => ({
      ...project,
      id,
      isCurrent: config.currentProject?.id === id,
    }))
  }

  readConfig(): LoopressConfig {
    const parsed = readJsonFile(this.getConfigFilePath())
    if (parsed === null) {
      return {currentProject: null, projects: {}}
    }

    return this.sanitizeConfig(parsed)
  }

  removeEnvironment(projectId: string, envName: string): void {
    const config = this.readConfig()
    const project = config.projects[projectId]
    if (!project) return

    Reflect.deleteProperty(project.environments, envName)
    this.writeConfig(config)
  }

  removeProject(id: string): void {
    const config = this.readConfig()
    Reflect.deleteProperty(config.projects, id)

    if (config.currentProject?.id === id) {
      const [nextId] = Object.keys(config.projects)
      config.currentProject = nextId ? {id: nextId} : null
    }

    this.writeConfig(config)
  }

  // Repointed by the `init` hook to oclif's native configDir once the real CLI Config is
  // available. The constructor default only serves contexts that bypass the oclif lifecycle
  // (e.g. commands instantiated directly in unit tests).
  setConfigDir(configDir: string): void {
    this.configDir = configDir
  }

  setCurrent(projectId: string): void {
    const config = this.readConfig()
    if (!Object.hasOwn(config.projects, projectId)) return
    config.currentProject = {id: projectId}
    this.writeConfig(config)
  }

  setEnvironment(projectId: string, envName: string, env: EnvironmentConfig): void {
    const config = this.readConfig()
    const project = config.projects[projectId]
    if (!project) return

    project.environments[envName] = env
    config.currentProject ??= {id: projectId}

    this.writeConfig(config)
  }

  setEnvironmentApiId(projectId: string, envName: string, apiEnvironmentId: string): void {
    const config = this.readConfig()
    const env = config.projects[projectId]?.environments[envName]
    if (!env) return

    env.apiEnvironmentId = apiEnvironmentId
    this.writeConfig(config)
  }

  setProject(id: string, project: ProjectConfig): void {
    const config = this.readConfig()
    config.projects[id] = project

    config.currentProject ??= {id}

    this.writeConfig(config)
  }

  setProjectApiId(id: string, apiProjectId: string): void {
    const config = this.readConfig()
    const project = config.projects[id]
    if (!project) return

    project.apiProjectId = apiProjectId
    this.writeConfig(config)
  }

  setTelemetryDisabled(disabled: boolean): void {
    const config = this.readConfig()
    config.telemetry = {disabled}
    this.writeConfig(config)
  }

  writeConfig(config: LoopressConfig): void {
    writeJsonFileAtomic(this.getConfigFilePath(), config)
  }

  private isProjectConfig(value: unknown): value is ProjectConfig {
    return isRecord(value) && typeof value.name === 'string' && isRecord(value.environments)
  }

  // Configs written before the rename (and CI secrets made from them) keep the Application Password
  // in `token`: read it as `appPassword`, silently. Only `appPassword` is ever written back.
  private migrateEnvironments(project: ProjectConfig): ProjectConfig {
    const environments: Record<string, EnvironmentConfig> = {}
    for (const [name, env] of Object.entries(project.environments)) {
      if (!isRecord(env)) {
        environments[name] = env
        continue
      }

      const {token, ...rest} = env as EnvironmentConfig & {token?: unknown}
      environments[name] = typeof token === 'string' && rest.appPassword === undefined ? {...rest, appPassword: token} : rest
    }

    return {...project, environments}
  }

  // Real CLI runs get this from the `init` hook (src/hooks/init.ts) before any command runs.
  // Throwing when it's unset (rather than falling back to a hardcoded path) surfaces tests that
  // forgot to configure the manager instead of silently touching some default location.
  private requireConfigDir(): string {
    if (!this.configDir) throw new Error('ProjectConfigManager used before setConfigDir() was called')
    return this.configDir
  }

  private sanitizeConfig(value: unknown): LoopressConfig {
    if (!isRecord(value)) return {currentProject: null, projects: {}}

    const telemetry = this.sanitizeTelemetry(value.telemetry)
    return {
      currentProject: this.sanitizeCurrentProject(value.currentProject),
      projects: this.sanitizeProjects(value.projects),
      ...(telemetry && {telemetry}),
    }
  }

  private sanitizeCurrentProject(value: unknown): CurrentProjectPointer | null {
    // A legacy `env` field, from when switch also picked the environment, is dropped here.
    return isRecord(value) && typeof value.id === 'string' ? {id: value.id} : null
  }

  private sanitizeProjects(value: unknown): Record<string, ProjectConfig> {
    if (!isRecord(value)) return {}

    const projects: Record<string, ProjectConfig> = {}
    for (const [id, project] of Object.entries(value)) {
      if (this.isProjectConfig(project)) projects[id] = this.migrateEnvironments(project)
    }

    return projects
  }

  private sanitizeTelemetry(value: unknown): TelemetryConfig | undefined {
    return isRecord(value) && typeof value.disabled === 'boolean' ? {disabled: value.disabled} : undefined
  }
}

export const configManager = new ProjectConfigManager()
