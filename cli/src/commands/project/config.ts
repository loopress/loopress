import {confirm, input, password as passwordPrompt, select} from '@inquirer/prompts'
import {Command} from '@oclif/core'

import type {EnvironmentConfig, ProjectConfig} from '../../types/config.js'

import {isInteractive} from '../../adapters/prompts/interactive.js'
import {bootstrapLoopressFull} from '../../adapters/wordpress/bootstrap-full-install.js'
import {getCapabilities} from '../../adapters/wordpress/capabilities.js'
import {environmentTypeMismatch} from '../../adapters/wordpress/environment-type.js'
import {installUrl} from '../../adapters/wordpress/install-url.js'
import {isLoopressFullActive} from '../../adapters/wordpress/plugin-detection.js'
import {sweepTempAdmins} from '../../adapters/wordpress/temp-admin.js'
import {authorizeWithBrowser} from '../../adapters/wordpress/wp-authorize-flow.js'
import {isLocalHost, PLAIN_HTTP_HOST_MESSAGE, WpClient} from '../../adapters/wordpress/wp-client.js'
import {diagnoseWpSite} from '../../adapters/wordpress/wp-site-diagnostic.js'
import {authManager} from '../../config/auth.manager.js'
import {configManager} from '../../config/project-config.manager.js'
import {withSpinner} from '../../render/spinner.js'
import {ENVIRONMENT_TYPES, type EnvironmentType} from '../../types/environment-type.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'
import Link from './link.js'

const NEW_PROJECT = '__new__'
const AUTH_BROWSER = 'browser'
const AUTH_MANUAL = 'manual'

export default class Config extends Command {
  static override description =
    'Add or update a project environment'

  static override examples = ['$ lps project config']

  async run(): Promise<void> {
    await this.parse(Config)

    if (!isInteractive()) {
      this.error(
        'lps project config asks its questions interactively and needs a terminal. Configure the project on your machine, then use environments in CI with --env.',
      )
    }

    const {projectId, projectName} = await this.resolveProject()

    const envType = await select<EnvironmentType>({
      choices: ENVIRONMENT_TYPES.map((value) => ({name: value, value})),
      message: 'Environment type',
    })

    const envName =
      (
        await input({
          default: envType,
          message: 'Environment name',
          validate: (value) => (value.trim().length > 0 ? true : 'Name cannot be empty'),
        })
      ).trim()

    const existingEnv = configManager.getEnvironment(projectId, envName)

    if (existingEnv) {
      const isOverwrite = await confirm({
        default: false,
        message: `"${projectName}/${envName}" already exists. Overwrite?`,
      })
      if (!isOverwrite) {
        this.log('Aborted.')
        return
      }
    }

    const rawUrl = await input({
      message: 'WordPress URL',
      validate(value): string | true {
        let parsed: URL
        try {
          parsed = new URL(value)
        } catch {
          return 'Invalid URL'
        }

        if (!['http:', 'https:'].includes(parsed.protocol)) {
          return 'URL must start with http:// or https://'
        }

        if (envType !== 'local' && parsed.protocol === 'http:') {
          return `Plain HTTP would send the Application Password in cleartext. Use HTTPS. Plain HTTP is allowed only for an environment of type "local" (this one is "${envName}", of type "${envType}").`
        }

        if (parsed.protocol === 'http:' && !isLocalHost(parsed.hostname)) {
          return `Plain HTTP to ${parsed.hostname} would send the Application Password in cleartext. ${PLAIN_HTTP_HOST_MESSAGE}`
        }

        return true
      },
    })
    let url = rawUrl
    while (url.endsWith('/')) {
      url = url.slice(0, -1)
    }

    const {appPassword, user} = await this.resolveCredentials(url)

    const credentials = `${user}:${appPassword}`

    const env: EnvironmentConfig = {
      addedAt: new Date().toISOString(),
      ...(existingEnv?.apiEnvironmentId && {apiEnvironmentId: existingEnv.apiEnvironmentId}),
      appPassword: credentials,
      name: envName,
      type: envType,
      url,
    }

    await this.checkTypeAgainstSite(env)

    if (configManager.getProject(projectId)) {
      configManager.setEnvironment(projectId, envName, env)
    } else {
      const project: ProjectConfig = {
        addedAt: new Date().toISOString(),
        environments: {[envName]: env},
        name: projectName,
      }
      configManager.setProject(projectId, project)
    }

    this.log(`✓ "${projectName}/${envName}" configured`)

    await this.maybeBootstrapLoopressFull(env)
    await this.maybeLink(projectId, envName)
  }

  // The type is only what is typed here: the site knows its own. A mismatch stops before anything
  // is saved; a site that cannot be asked skips the check, it never blocks.
  private async checkTypeAgainstSite(env: EnvironmentConfig): Promise<void> {
    if (!env.appPassword) return
    let reported: string
    try {
      reported = (await getCapabilities(new WpClient(env.url, env.appPassword, env), env.name)).environmentType
    } catch (error) {
      this.log(`Could not check the environment type against the site (${errorMessage(error)}): check skipped.`)
      return
    }

    const mismatch = environmentTypeMismatch(env.name, env.type, reported)
    if (mismatch) this.error(`${mismatch} Nothing was saved.`)
  }

  private async maybeBootstrapLoopressFull(env: EnvironmentConfig): Promise<void> {
    const {appPassword, url} = env
    if (!appPassword) return // env was just built with one a few lines up; guard only narrows the type

    const wp = new WpClient(url, appPassword, env)

    // Before the "already active" early return: an install killed mid-way (SIGKILL, power loss)
    // may have activated Full and still left its temp admin behind, and re-running this command
    // is the documented fix for both.
    await this.sweepLeftoverTempAdmins(wp)

    // A detection failure (network hiccup, plugins REST disabled) is treated as "assume it's
    // there" rather than surprising the user with an account-creating prompt they didn't ask
    // for; `lps project config` can simply be re-run if it genuinely isn't installed.
    const isAlreadyActive = await isLoopressFullActive(wp).catch(() => true)
    if (isAlreadyActive) return

    const isProceed = await confirm({
      default: true,
      message:
        'Loopress Full was not detected on this site. Install it now? (creates a temporary admin account, removed automatically afterward)',
    })
    if (!isProceed) return

    const wpUrl = installUrl(await wp.get<unknown>('').catch((): unknown => null), url)
    try {
      await withSpinner('Installing Loopress Full', async () =>
        bootstrapLoopressFull(wp, wpUrl, (message) => {
          this.log(message)
        }),
      )
    } catch (error) {
      this.warn(errorMessage(error))
    }
  }

  private async maybeLink(projectId: string, envName: string): Promise<void> {
    if (!isInteractive() || !authManager.getAuth()?.token) return

    const isLinked =
      Boolean(configManager.getProject(projectId)?.apiProjectId) &&
      Boolean(configManager.getEnvironment(projectId, envName)?.apiEnvironmentId)
    if (isLinked) return

    const isProceed = await confirm({default: true, message: 'Link it on Loopress?'})
    if (!isProceed) return

    try {
      await new Link([], this.config).linkProjects(projectId)
    } catch (error) {
      // The project is saved, so the command finishes, but not with a success.
      this.warn(errorMessage(error))
      process.exitCode = 1
    }
  }

  private async promptManualCredentials(): Promise<{appPassword: string; user: string}> {
    const user = await input({
      message: 'Username',
      validate: (value) => (value.trim().length > 0 ? true : 'Username cannot be empty'),
    })

    const appPassword = await passwordPrompt({
      mask: '*',
      message: 'Application password',
      validate: (value) => (value.trim().length > 0 ? true : 'Application password cannot be empty'),
    })

    return {appPassword, user}
  }

  private async resolveCredentials(url: string): Promise<{appPassword: string; user: string}> {
    const authMode = await select({
      choices: [
        {name: 'Authorize in my browser (recommended)', value: AUTH_BROWSER},
        {name: 'Enter credentials manually', value: AUTH_MANUAL},
      ],
      message: 'How do you want to authenticate?',
    })

    if (authMode === AUTH_MANUAL) {
      return this.promptManualCredentials()
    }

    const diagnostic = await diagnoseWpSite(url)
    if (!diagnostic.ok) {
      this.warn(`${diagnostic.reason}\nFalling back to manual credential entry.`)
      return this.promptManualCredentials()
    }

    try {
      const {password, userLogin} = await authorizeWithBrowser(diagnostic.wpUrl, (message) => { this.log(message); })
      return {appPassword: password, user: userLogin}
    } catch (error) {
      this.warn(`${errorMessage(error)}\nFalling back to manual credential entry.`)
      return this.promptManualCredentials()
    }
  }

  private async resolveProject(): Promise<{projectId: string; projectName: string}> {
    const projects = configManager.listProjects()

    if (projects.length > 0) {
      const choice = await select({
        choices: [
          ...projects.map((project) => ({name: project.name, value: project.id})),
          {name: 'Add a new project…', value: NEW_PROJECT},
        ],
        message: 'Project',
      })

      const project = projects.find((p) => p.id === choice)
      if (project) return {projectId: project.id, projectName: project.name}
    }

    const existingNames = new Set(projects.map((project) => project.name.trim().toLowerCase()))

    const projectName = await input({
      message: 'Project name',
      validate(value) {
        const trimmed = value.trim()
        if (trimmed.length === 0) return 'Name cannot be empty'
        if (existingNames.has(trimmed.toLowerCase())) return `A project named "${trimmed}" already exists`
        return true
      },
    })

    return {projectId: configManager.createProjectId(projectName.trim()), projectName: projectName.trim()}
  }

  private async sweepLeftoverTempAdmins(wp: WpClient): Promise<void> {
    try {
      const removed = await sweepTempAdmins(wp)
      if (removed.length > 0) this.log(`✓ Removed ${pluralize(removed.length, 'leftover temporary admin account')}: ${removed.join(', ')}`)
    } catch (error) {
      this.warn(errorMessage(error))
    }
  }
}
