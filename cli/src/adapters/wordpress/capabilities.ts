import type {ResourceDirKind} from '../files/resource-dirs.js'

import {ACF, APP, BLOCK, FORM, HOOK, PAGE, PATTERN, ROUTE, SNIPPET, THEME_STYLE} from '../../resources/index.js'
import {isNotFoundError, type WpClient} from './wp-client.js'

// What `GET loopress/v1/capabilities` answers (the plugin's CapabilitiesController). Read before
// running anything, instead of pushing and recognizing the site's error afterwards.
export type SiteCapabilities = {
  edition: 'full' | 'light'
  environmentType: string
  // `snippets` is absent on Loopress Light, which has no snippet sync at all. `acfVersion`: the ACF
  // loaded on the site (null when none is, absent on a plugin from before it). With `acf` false,
  // an ACF older than the 6.1 Loopress needs. `snippetPlugin`: the wordpress.org slug of the snippet
  // plugin in use, null when none or several are, absent on a plugin from before it.
  integrations: {acf: boolean; acfVersion?: null | string | undefined; form: boolean; snippetPlugin?: null | string | undefined; snippets?: boolean | undefined}
  // Same list as `resources`, sent by the plugin until a later release drops it.
  modules?: string[] | undefined
  // A multisite network, where the routes that change code or switch themes need a super admin.
  // Absent on a plugin from before it.
  multisite?: boolean | undefined
  // The resources the plugin handles: Light's own, plus `api`, `apps`, `blocks`, `dependencies`,
  // `hooks`, `pages`, `snippets` on Full. A plugin from before `resources` sends `modules` only,
  // which getCapabilities copies here.
  resources: string[]
  // The versions the site runs, in full (`6.6.2`, `8.1.27`). Absent on a plugin from before it.
  runtime?: undefined | {php: string; wordpress: string}
  theme: {
    active: string
    // The Loopress child of the block theme in use. Absent on Light, null when the site can't
    // have one (a classic theme, or another child theme active).
    child?: null | undefined | {active: boolean; exists: boolean; stylesheet: string}
    isBlock: boolean
    // The active theme is a child theme whose parent is not on the server. Absent on a plugin from before it.
    parentMissing?: boolean | undefined
    template: string
  }
  version: string
}

export const CAPABILITIES_ENDPOINT = 'loopress/v1/capabilities'
export const THEME_ACTIVATE_ENDPOINT = 'loopress/v1/theme/activate'

// One request per site and per process: the aggregate commands ask about every resource.
const cache = new WeakMap<WpClient, Promise<SiteCapabilities>>()

// `site` names it in the error, the environment name or its URL.
// `fresh`: read again, after something changed what the site can hold (a plugin activated).
export async function getCapabilities(wp: WpClient, site: string, fresh = false): Promise<SiteCapabilities> {
  let capabilities = fresh ? undefined : cache.get(wp)
  if (!capabilities) {
    const tooOld = `The Loopress plugin on ${site} is too old for this CLI. Update it, then try again.`
    capabilities = wp
      .get<SiteCapabilities>(CAPABILITIES_ENDPOINT)
      .catch((error: unknown) => {
        if (isNotFoundError(error)) {
          throw new Error(`The Loopress plugin on ${site} is not active, or is too old for this CLI. Activate or update it, then try again.`, {cause: error})
        }

        throw error
      })
      .then((result) => {
        // A plugin from before `resources` answers with `modules` only, one from before that without either.
        const sent: {modules?: unknown; resources?: unknown} = result
        const resources: unknown = sent.resources ?? sent.modules
        if (!Array.isArray(resources)) throw new Error(tooOld)
        return {...result, resources: resources.filter((resource): resource is string => typeof resource === 'string')}
      })
    cache.set(wp, capabilities)
    // A failed lookup is not remembered: a later caller asks the site again.
    const pending = capabilities
    pending.catch(() => {
      if (cache.get(wp) === pending) cache.delete(wp)
    })
  }

  return capabilities
}

// Why the site can't hold a kind of resource: `plugins` are the wordpress.org slugs that would
// provide it, `fix` a fixed remedy when no plugin does. `needsFull`: the plugin edition is the
// cause, not a third-party plugin.
export type MissingIntegration = {fix?: string; needsFull?: true; plugins?: string[]; reason: string}

type IntegrationCheck = (capabilities: SiteCapabilities) => MissingIntegration | undefined

// `what` needs the `module` feature of Loopress Full.
export function missingModule(module: string, what: string, {resources}: SiteCapabilities): MissingIntegration | undefined {
  return resources.includes(module) ? undefined : {fix: 'Install Loopress Full', needsFull: true, reason: `${what} need Loopress Full`}
}

const needsModule =
  (module: string, what: string): IntegrationCheck =>
  (capabilities) =>
    missingModule(module, what, capabilities)

// `version`: the ACF loaded on the site. One older than 6.1 is loaded but lacks the API the plugin
// syncs through.
function missingAcf(version: null | string | undefined): MissingIntegration {
  // `plugins` too: a push that updates ACF earlier in the run lets the ACF step through.
  if (typeof version === 'string') return {fix: 'Update ACF to 6.1 or later', plugins: ['advanced-custom-fields', 'secure-custom-fields'], reason: `ACF 6.1 or later is required, the site runs ${version}`}
  return {plugins: ['advanced-custom-fields', 'secure-custom-fields'], reason: 'ACF is not active'}
}

function classicTheme({theme}: SiteCapabilities): MissingIntegration | undefined {
  return theme.isBlock ? undefined : {reason: `the active theme "${theme.active}" is a classic theme`}
}

// The files of the Loopress child theme, which only a block theme can have.
const needsChildTheme: IntegrationCheck = (capabilities) => missingModule('pages', 'templates and parts', capabilities) ?? classicTheme(capabilities)

// The kinds of resource a site may be unable to hold. The table keys are resource ids; the first
// argument of needsModule/missingModule is the capability name the plugin returns in the site's
// `resources` list (`hooks`, `snippets`...), a contract with installed sites: never rename it. Every other kind needs nothing from it.
const INTEGRATION_CHECKS: Partial<Record<ResourceDirKind, IntegrationCheck>> = {
  [ACF.id]: ({integrations}) => (integrations.acf ? undefined : missingAcf(integrations.acfVersion)),
  [APP.id]: needsModule('apps', 'apps'),
  route: needsModule('api', 'REST routes'),
  [BLOCK.id]: needsModule('blocks', 'dynamic blocks'),
  blockCss: needsChildTheme,
  css: needsChildTheme,
  [FORM.id]: ({integrations}) => (integrations.form ? undefined : {plugins: ['wpforms-lite'], reason: 'no supported form plugin is active'}),
  hook: needsModule('hooks', 'hooks'),
  [PAGE.id]: needsModule('pages', 'pages'),
  part: needsChildTheme,
  pattern: needsModule('pages', 'block patterns'),
  snippet(capabilities) {
    const missing = missingModule('snippets', 'snippets', capabilities)
    if (missing) return missing
    return capabilities.integrations.snippets === true
      ? undefined
      : {plugins: ['code-snippets', 'insert-headers-and-footers'], reason: 'no supported snippet plugin is active'}
  },
  template: needsChildTheme,
  [THEME_STYLE.id]: classicTheme,
}

// Why the site can't hold this kind of resource, or undefined when it can (or the kind needs
// nothing from the site).
export function missingIntegration(kind: ResourceDirKind, capabilities: SiteCapabilities): MissingIntegration | undefined {
  return INTEGRATION_CHECKS[kind]?.(capabilities)
}

// How to fix a missing integration, given the plugins loopress.json declares: declared but
// inactive needs activating, otherwise declaring (an added plugin is active by default).
export function integrationFix(missing: MissingIntegration, declared: string[]): string | undefined {
  if (missing.fix) return missing.fix
  if (!missing.plugins) return undefined

  const plugin = missing.plugins.find((candidate) => declared.includes(candidate))
  if (plugin) return `The project declares ${plugin}: remove its "active": false from loopress.json if it has one, then run \`lps plugin push\``

  const [first, ...alternatives] = missing.plugins
  if (first === undefined) return undefined
  const or = alternatives.length > 0 ? ` (or ${alternatives.join(', ')})` : ''
  return `Add ${first}${or} to the project: \`lps plugin add ${first}\`, then \`lps plugin push\``
}

// The command topics that act on one kind of resource the site may be unable to hold
// (`lps hook push`, `lps acf list`...), so they can say so instead of surfacing the 404. `publish`
// goes through the console, not the site. `scf` is the alias of `acf`.
const TOPIC_KINDS: Record<string, ResourceDirKind> = {[ACF.id]: ACF.id, [APP.id]: APP.id, [BLOCK.id]: BLOCK.id, [FORM.id]: FORM.id, [HOOK.id]: HOOK.id, [PAGE.id]: PAGE.id, [PATTERN.id]: PATTERN.id, [ROUTE.id]: ROUTE.id, scf: ACF.id, [SNIPPET.id]: SNIPPET.id}

export function commandResourceKind(commandId: string | undefined): ResourceDirKind | undefined {
  const [topic, action] = (commandId ?? '').split(':', 2)
  if (!topic || !action || action === 'publish') return undefined
  return TOPIC_KINDS[topic]
}

// The commands that need a Loopress Full feature though they act on no single kind of resource:
// Composer, plugin sync and block themes' templates.
const COMMAND_MODULES: Record<string, [module: string, what: string]> = {
  'composer:push': ['dependencies', 'Composer files'],
  'plugin:push': ['dependencies', 'Composer files'],
  'theme:child:diff': ['pages', 'templates and parts'],
  'theme:child:list': ['pages', 'templates and parts'],
  'theme:child:push': ['pages', 'templates and parts'],
  'theme:child:rollback': ['pages', 'templates and parts'],
}

export function commandNeedsCapabilities(commandId: string | undefined): boolean {
  return commandResourceKind(commandId) !== undefined || COMMAND_MODULES[commandId ?? ''] !== undefined
}

// Why the site can't run this command, or undefined when it can (or needs no module).
export function missingForCommand(commandId: string | undefined, capabilities: SiteCapabilities): MissingIntegration | undefined {
  const kind = commandResourceKind(commandId)
  if (kind) return missingIntegration(kind, capabilities)
  const requirement = COMMAND_MODULES[commandId ?? '']
  return requirement ? missingModule(requirement[0], requirement[1], capabilities) : undefined
}

// "Not supported by <site>: <reason>. <fix>.", for the single-resource commands.
export function unsupportedMessage(missing: MissingIntegration, site: string, declared: string[]): string {
  const fix = integrationFix(missing, declared)
  const fixSentence = fix ? ` ${fix}.` : ''
  return `Not supported by ${site}: ${missing.reason}.${fixSentence}`
}

export type ThemeActivation = {active: string; changed: boolean; previous: string}

export async function activateTheme(wp: WpClient, stylesheet: string): Promise<ThemeActivation> {
  const activation = await wp.post<ThemeActivation>(THEME_ACTIVATE_ENDPOINT, {stylesheet})
  cache.delete(wp)
  return activation
}

// `6.6.2` -> `6.6`, `8.1.27` -> `8.1`, `8.4.0-dev` -> `8.4`. Undefined for anything else.
export function minorVersion(version: string): string | undefined {
  return /^\d+\.\d+/u.exec(version)?.[0]
}

// The site's WordPress and PHP minors, undefined when the plugin predates `runtime` or sends
// something that isn't a version.
export function siteRuntime({runtime}: SiteCapabilities): undefined | {php: string; wordpress: string} {
  if (!runtime) return undefined
  const php = minorVersion(runtime.php)
  const wordpress = minorVersion(runtime.wordpress)
  return php && wordpress ? {php, wordpress} : undefined
}
