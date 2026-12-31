import {confirm, input, password as passwordPrompt, select} from '@inquirer/prompts'
import {Command} from '@oclif/core'

import type {EnvironmentConfig, ProjectConfig} from '../../types/config.js'

import {isInteractive} from '../../adapters/prompts/interactive.js'
import {bootstrapLoopressFull} from '../../adapters/wordpress/bootstrap-full-install.js'
import {getCapabilities} from '../../adapters/wordpress/capabilities.js'
import {siteEnvironmentType} from '../../adapters/wordpress/environment-type.js'
import {installUrl} from '../../adapters/wordpress/install-url.js'
import {detectLoopressPlugins} from '../../adapters/wordpress/plugin-detection.js'
import {fetchSiteTitle} from '../../adapters/wordpress/site-title.js'
import {sweepTempAdmins} from '../../adapters/wordpress/temp-admin.js'
import {authorizeWithBrowser} from '../../adapters/wordpress/wp-authorize-flow.js'
import {isLocalHost, PLAIN_HTTP_HOST_MESSAGE, WpClient} from '../../adapters/wordpress/wp-client.js'
import {diagnoseWpSite} from '../../adapters/wordpress/wp-site-diagnostic.js'
import {authManager} from '../../config/auth.manager.js'
import {configManager} from '../../config/project-config.manager.js'
import {withSpinner} from '../../render/spinner.js'
import {ENVIRONMENT_TYPES, type EnvironmentType, isEnvironmentType} from '../../types/environment-type.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'
import Link from './link.js'

const NEW_PROJECT = '__new__'
const AUTH_BROWSER = 'browser'
const AUTH_MANUAL = 'manual'
const INSTALL_FULL = 'full'
const INSTALL_LIGHT = 'light'
const INSTALL_NONE = 'none'

function stripTrailingSlashes(url: string): string {
  let stripped = url
  while (stripped.endsWith('/')) {
    stripped = stripped.slice(0, -1)
  }

  return stripped
}

// Two spellings of one site (trailing slash, host case). A hand-edited config.json may hold anything.
function comparableUrl(url: string): string {
  return stripTrailingSlashes(URL.canParse(url) ? new URL(url).href : url)
}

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

    const url = await this.askUrl()
    const {projectId, projectName} = await this.resolveProject(url)
    const {appPassword, user} = await this.resolveCredentials(url)
    const credentials = `${user}:${appPassword}`

    // The type is not known yet, and a WpClient needs one to accept plain HTTP: askUrl() only lets
    // `http://` through to a local host, and the type is checked before anything is saved.
    const wp = new WpClient(url, credentials, {type: 'local'})

    await this.ensurePlugin(wp, url)
    const envType = await this.resolveType(wp, url)

    if (envType !== 'local' && new URL(url).protocol === 'http:') {
      this.error(
        `Plain HTTP would send the Application Password in cleartext, and it is allowed only for an environment of type "local" (this site is "${envType}"). Use HTTPS, or set WP_ENVIRONMENT_TYPE to "local" on the site. Nothing was saved.`,
      )
    }

    const {existingEnv, name: envName} = await this.resolveEnvironment(projectId, projectName, url, envType)

    const env: EnvironmentConfig = {
      addedAt: new Date().toISOString(),
      ...(existingEnv?.apiEnvironmentId && {apiEnvironmentId: existingEnv.apiEnvironmentId}),
      appPassword: credentials,
      name: envName,
      type: envType,
      url,
    }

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

    if (existingEnv && existingEnv.type !== envType) {
      this.log(`The type of "${projectName}/${envName}" changed from "${existingEnv.type}" to "${envType}".`)
    }

    this.log(`✓ "${projectName}/${envName}" configured`)

    // An environment keeps its name when its type becomes "local", and `lps dev` looks up the name.
    if (envType === 'local' && envName !== 'local' && !configManager.getEnvironment(projectId, 'local')) {
      this.log(
        `\`lps dev\` needs an environment named "local". To get one, remove "${envName}" with \`lps project rm\`, then run \`lps project config\` again.`,
      )
    }

    await this.maybeLink(projectId, envName)
  }

  private async askUrl(): Promise<string> {
    const url = await input({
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

        if (parsed.protocol === 'http:' && !isLocalHost(parsed.hostname)) {
          return `Plain HTTP to ${parsed.hostname} would send the Application Password in cleartext. ${PLAIN_HTTP_HOST_MESSAGE}`
        }

        return true
      },
    })
    return stripTrailingSlashes(url)
  }

  private async ensurePlugin(wp: WpClient, url: string): Promise<void> {
    // Before the detection: an install killed mid-way (SIGKILL, power loss) may have activated Full
    // and still left its temp admin behind, and re-running this command is the documented fix for both.
    await this.sweepLeftoverTempAdmins(wp)

    // A detection failure (network hiccup, plugins REST disabled) is treated as "assume it's
    // there" rather than surprising the user with an account-creating prompt they didn't ask
    // for; `lps project config` can simply be re-run if it genuinely isn't installed.
    const plugins = await detectLoopressPlugins(wp).catch(() => null)
    if (!plugins || plugins.full) return

    if (plugins.light?.active) {
      this.log('Loopress Light is active on this site: Loopress Full adds code and Composer.')
      return
    }

    const choice = await select({
      choices: [
        {name: 'Loopress Full: configuration and code (creates a temporary admin account, removed automatically afterward)', value: INSTALL_FULL},
        {name: 'Loopress Light: configuration only, from WordPress.org', value: INSTALL_LIGHT},
        {name: 'No install', value: INSTALL_NONE},
      ],
      default: INSTALL_FULL,
      message: 'Loopress is not active on this site. Install it now?',
    })

    if (choice === INSTALL_FULL) await this.installFull(wp, url)
    if (choice === INSTALL_LIGHT) await this.installLight(wp, plugins.light?.file)
  }

  private async installFull(wp: WpClient, url: string): Promise<void> {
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

  // Through WordPress's own REST API: no temporary admin, no browser. `installed`: Light is there
  // but inactive, so it is only activated.
  private async installLight(wp: WpClient, installed: string | undefined): Promise<void> {
    try {
      await withSpinner('Installing Loopress Light', async () =>
        installed
          ? wp.put(`wp/v2/plugins/${installed.replace(/\.php$/u, '')}`, {status: 'active'})
          : wp.post('wp/v2/plugins', {slug: 'loopress-light', status: 'active'}),
      )
      this.log('Loopress Light installed and activated.')
    } catch (error) {
      this.warn(`Could not install Loopress Light: ${errorMessage(error)}`)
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

  // An environment at this URL is updated under its own name (how credentials are renewed). A new
  // one is named after its type, and never takes over a name that points elsewhere.
  private async resolveEnvironment(
    projectId: string,
    projectName: string,
    url: string,
    envType: EnvironmentType,
  ): Promise<{existingEnv?: EnvironmentConfig | undefined; name: string}> {
    const sameUrl = configManager.listEnvironments(projectId).filter((env) => comparableUrl(env.url) === comparableUrl(url))

    const [first, ...others] = sameUrl
    if (first) {
      const name =
        others.length === 0
          ? first.name
          : await select({
              choices: sameUrl.map((env) => ({name: env.name, value: env.name})),
              message: `Several environments use ${url}. Which one do you want to update?`,
            })
      return {existingEnv: sameUrl.find((env) => env.name === name), name}
    }

    const taken = configManager.getEnvironment(projectId, envType)
    if (!taken) return {name: envType}

    this.log(
      `"${projectName}/${envType}" is already ${taken.url}. A site that sets no WP_ENVIRONMENT_TYPE reports "production". Choose another name for this one. To move "${envType}" here instead, stop with Ctrl-C, remove it with \`lps project rm\`, then run \`lps project config\` again.`,
    )
    const name = await input({
      message: 'Environment name',
      validate(value): string | true {
        const trimmed = value.trim()
        if (trimmed.length === 0) return 'Name cannot be empty'
        return configManager.getEnvironment(projectId, trimmed) ? `"${trimmed}" already exists` : true
      },
    })
    return {name: name.trim()}
  }

  private async resolveProject(url: string): Promise<{projectId: string; projectName: string}> {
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
      default: await withSpinner(`Checking ${url}`, () => fetchSiteTitle(url)),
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

  // The site knows its own type: it is only asked when it cannot be read.
  private async resolveType(wp: WpClient, url: string): Promise<EnvironmentType> {
    try {
      // `fresh`: the plugin may just have been installed.
      const reported = (await getCapabilities(wp, url, true)).environmentType
      const type = siteEnvironmentType(reported)
      if (isEnvironmentType(type)) {
        const hint = type === 'production' ? '. If that is wrong, set WP_ENVIRONMENT_TYPE on the site: a site that sets nothing reports "production"' : ''
        this.log(`Environment type, as the site reports it: ${type}${hint}.`)
        return type
      }

      this.log(`The site reports an environment type Loopress does not know: "${reported}".`)
    } catch (error) {
      this.log(`Could not read the environment type from the site (${errorMessage(error)}).`)
    }

    return select<EnvironmentType>({
      choices: ENVIRONMENT_TYPES.map((value) => ({name: value, value})),
      message: 'Environment type',
    })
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
