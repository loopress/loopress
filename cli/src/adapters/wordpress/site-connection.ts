import type {EnvironmentConfig} from '../../types/config.js'

import {configManager} from '../../config/project-config.manager.js'
import {isEnvironmentType} from '../../types/environment-type.js'
import {isCi} from '../../utils/ci.js'
import {commandNeedsCapabilities, missingForCommand, type SiteCapabilities, unsupportedMessage} from './capabilities.js'
import {isAppPasswordStale, rotateAppPassword} from './rotate-app-password.js'

type Fail = (message: string) => never

// Order: --env, then the project's default (see getDefaultEnvironment). The project comes from
// loopress.json when pinned, from `lps project switch` otherwise. `environments` takes every
// environment of the project, the target included (see environment-urls.ts), as soon as the
// project is found: a command with an optional environment keeps them when no target resolves.
export function resolveEnvironment(ctx: {
  environments: (environments: EnvironmentConfig[]) => void
  envName: string | undefined
  error: Fail
  // The project pinned in loopress.json, if any.
  pinnedProjectId: string | undefined
}): {env: EnvironmentConfig; projectId: string} {
  const {envName} = ctx
  const projectId = ctx.pinnedProjectId ?? configManager.getCurrentProject()?.id
  if (!projectId) ctx.error('No project configured. Run `lps project config` first.')

  const project = configManager.getProject(projectId)
  if (!project) {
    ctx.error(`Project "${projectId}" (from loopress.json) not found. Run \`lps project config\` to configure it.`)
  }

  ctx.environments(Object.values(project.environments))
  const envNames = Object.keys(project.environments)
  if (envNames.length === 0) {
    ctx.error(`Project "${project.name}" has no environments configured. Run \`lps project config\` to add one.`)
  }

  if (envName) return {env: pickEnvironment(project, envName, ctx.error), projectId}

  const env = configManager.getDefaultEnvironment(projectId)
  if (!env) {
    ctx.error(`Project "${project.name}" has no "local" environment, pass --env to pick one. Available: ${envNames.join(', ')}`)
  }

  return {env: assertTyped(env, ctx.error), projectId}
}

// Rotation revokes the old app password, so a copy stored as a CI secret now gets a 401.
export function ciRefreshHint(envName: string): string {
  const escaped = envName.replaceAll("'", String.raw`'\''`)
  const name = `'${escaped}'`
  const capture = `cfg=$(lps project export --env ${name})`
  return `The CI copy of the "${envName}" credentials is now revoked. Refresh it: \`${capture} && gh secret set LOOPRESS_CONFIG --body "$cfg"\` (GitLab: \`${capture} && glab variable update LOOPRESS_CONFIG "$cfg" --type file\`).`
}

// Silent, best-effort: a stale app password still works, so a failed rotation attempt
// (offline, site down) just tries again on the next command instead of blocking this one.
// `skip` (a dry run, the first pass of `lps pull`): rotating writes a new credential, a real side
// effect such a run promises not to cause. CI is excluded too: rotating revokes the old password,
// but a runner's config.json (a CI secret copy) is thrown away at the end of the job, so every
// later run would get a 401. `rotated` takes the new environment, `notice` the CI refresh hint.
export async function autoRotate(ctx: {
  notice: (envName: string) => void
  projectId: string
  rotated: (env: EnvironmentConfig) => void
  siteConfig: EnvironmentConfig
  skip: boolean
  warn: (message: string) => void
}): Promise<void> {
  if (ctx.skip) return

  const {appPassword} = ctx.siteConfig
  if (!appPassword || !isAppPasswordStale(ctx.siteConfig.addedAt)) return

  // Set by `lps promote --dry-run` around its delegated pull: a preview must not revoke anything.
  if (process.env.LOOPRESS_NO_AUTO_ROTATE) return

  if (isCi()) {
    ctx.warn(
      `The app password for "${ctx.siteConfig.name}" is older than 90 days. Auto-rotation is skipped in CI, run \`lps project rotate\` where this config.json lives, then update the CI secret.`,
    )
    return
  }

  try {
    const rotated = await rotateAppPassword({...ctx.siteConfig, appPassword})
    ctx.rotated(rotated)
    configManager.setEnvironment(ctx.projectId, rotated.name, rotated)
    ctx.notice(rotated.name)
  } catch {
    // swallowed: see comment above
  }
}

// A command on a single kind of resource (`lps hook push`) says what `lps push` says when the
// site can't hold it, instead of failing on the 404. A site whose capabilities can't be read
// (too old a plugin, unreachable) lets the command run and report its own error.
export async function assertSiteSupportsResource(ctx: {
  capabilities: () => Promise<SiteCapabilities>
  commandId: string | undefined
  // The plugins loopress.json declares.
  declaredPlugins: string[]
  envName: string
  error: Fail
}): Promise<void> {
  if (!commandNeedsCapabilities(ctx.commandId)) return
  let missing
  try {
    missing = missingForCommand(ctx.commandId, await ctx.capabilities())
  } catch {
    return
  }

  if (!missing) return
  ctx.error(unsupportedMessage(missing, ctx.envName, ctx.declaredPlugins))
}

function pickEnvironment(project: {environments: Record<string, EnvironmentConfig>; name: string}, envName: string, error: Fail): EnvironmentConfig {
  const env = project.environments[envName]
  if (!env) {
    error(`Environment "${envName}" not found in project "${project.name}". Available: ${Object.keys(project.environments).join(', ')}`)
  }

  return assertTyped(env, error)
}

// Environments written before types existed have none: the production guard can't tell what they are.
function assertTyped(env: EnvironmentConfig, error: Fail): EnvironmentConfig {
  if (!isEnvironmentType(env.type)) {
    error(`Environment "${env.name}" has no type. Run \`lps project config\` to set it.`)
  }

  return env
}
