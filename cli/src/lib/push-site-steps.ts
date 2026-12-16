import {MENU, pushTarget, SNIPPET} from '../resources/index.js'
import {pinActive} from '../types/plugin.js'
import {type LoopressLocalConfig} from '../utils/loopress-config.js'
import {projectHasChildThemeFiles, projectUses, type ResourceDirKind} from '../utils/resource-dirs.js'
import {integrationFix, type MissingIntegration, missingIntegration, missingModule, type SiteCapabilities} from './capabilities.js'

// `reason`: set when --skip-unsupported turned a refusal into a skip.
export type Skip = {note: string; reason?: string; status: 'pushed' | 'skipped'}

// `id`: the singular resource id `--only` / `--skip` take. `template` covers templates, parts and CSS.
export type PushTarget = {commandId: string; id: string; label: string}

// A step the site may be unable to hold: `skipUnused` skips it whenever the project doesn't use
// it, otherwise only when the site lacks it.
export type SiteStep = {commandId: string; missing: MissingIntegration | undefined; skipUnused: boolean; used: boolean}

// Backed by a plugin the site may not have (ACF, a form or a snippet plugin): a project without
// the resource's directory doesn't use it, and its push, dry run included, would only stop on the
// site's 409 or the missing directory.
const PLUGIN_BACKED: Record<string, ResourceDirKind> = {'acf:push': 'acf', 'form:push': 'form', [SNIPPET.push.commandId]: SNIPPET.directory.kind}

// Features of Loopress Full only: on Light, skipped while the project doesn't use them, refused
// upfront when it does. Like every other resource, skipped when the project doesn't use them.
const FULL_ONLY: Record<string, ResourceDirKind> = {'route:push': 'route', 'block:push': 'block', 'hook:push': 'hooks', 'page:push': 'page', 'pattern:push': 'pattern'}

// Always available on the site: nothing to refuse, but a project without the resource's
// directory has nothing to push, so the step is skipped instead of running on an empty directory.
const CORE_BACKED: Record<string, ResourceDirKind> = {'cpt:push': 'cpt', [MENU.push.commandId]: MENU.directory.kind, 'meta:push': 'meta', 'option:push': 'options', 'role:push': 'role', 'taxonomy:push': 'taxonomy'}

// Dependency-ish order: code first (plugins, composer), then the ACF definitions content
// relies on, then content itself.
export const PUSH_TARGETS: PushTarget[] = [
  {commandId: 'plugin:push', id: 'plugin', label: 'plugins'},
  {commandId: 'composer:push', id: 'composer', label: 'composer'},
  // Before ACF: a field group's location rule can target a Loopress post type or taxonomy.
  {commandId: 'cpt:push', id: 'cpt', label: 'post types'},
  {commandId: 'taxonomy:push', id: 'taxonomy', label: 'taxonomies'},
  {commandId: 'meta:push', id: 'meta', label: 'post meta'},
  {commandId: 'role:push', id: 'role', label: 'roles'},
  {commandId: 'acf:push', id: 'acf', label: 'ACF'},
  {commandId: 'route:push', id: 'route', label: 'REST routes'},
  {commandId: 'hook:push', id: 'hook', label: 'hooks'},
  // Before templates and pages, which place them (`wp:loopress/<slug>`).
  {commandId: 'block:push', id: 'block', label: 'dynamic blocks'},
  {commandId: 'form:push', id: 'form', label: 'forms'},
  // Before templates and pages, which can reference them (`wp:pattern`).
  {commandId: 'pattern:push', id: 'pattern', label: 'patterns'},
  // Before pages: WordPress refuses a page whose `template` it doesn't know yet.
  {commandId: 'theme:child:push', id: 'template', label: 'templates and parts'},
  // Belong to whichever theme is active, so right after its templates. Theme versions stay out:
  // installing or removing themes is `lps theme push`'s call.
  {commandId: 'theme:style:push', id: 'theme-style', label: 'Global Styles'},
  {commandId: 'page:push', id: 'page', label: 'pages'},
  pushTarget(MENU),
  {commandId: 'option:push', id: 'option', label: 'options'},
  pushTarget(SNIPPET),
]


// What `lps push` checks about a site before pushing anything: shared with `lps content copy`,
// which must refuse before it empties the local content. `skips` receives the steps to skip.
export function siteSteps({capabilities, config, dryRun, hasComposerJson, pluginPushSelected, skips}: {
  capabilities: SiteCapabilities
  config: LoopressLocalConfig
  dryRun: boolean
  hasComposerJson: boolean
  pluginPushSelected: boolean
  skips: Map<string, Skip>
}): SiteStep[] {
  const notConfigured = {note: 'not configured, skipped', status: 'skipped'} as const
  const declaredPlugins = Object.keys(config.plugins ?? {})
  if (!hasComposerJson) skips.set('composer:push', notConfigured)
  if (declaredPlugins.length === 0) skips.set('plugin:push', notConfigured)

  // Installed and activated by this run's first step, before the steps that need them: a fresh
  // site (CI, a new staging) gets ACF from loopress.json and its field groups in one push.
  // Not on Loopress Light: it has no plugin push, so nothing gets activated and the hint names
  // what the user can do there instead.
  const missingDependencies = missingModule('dependencies', 'plugins and Composer', capabilities)
  const activatedByPush = pluginPushSelected && !missingDependencies ? declaredPlugins.filter((slug) => pinActive(config.plugins?.[slug])) : []
  return [
    ...['plugin:push', 'composer:push'].map((commandId) => ({commandId, missing: missingDependencies, skipUnused: false, used: !skips.has(commandId)})),
    ...Object.entries(PLUGIN_BACKED).map(([commandId, kind]) => {
      const missing = missingIntegration(kind, capabilities)
      // Not missing when one of the plugins that would provide it is activated earlier in the run.
      const activated = missing?.plugins?.some((slug) => activatedByPush.includes(slug)) ?? false
      // A dry run activates nothing, so the site can't preview this step yet.
      if (activated && dryRun) skips.set(commandId, {note: `${missing?.reason} until this push activates it, skipped`, status: 'skipped'})
      const inWpAdmin = missing && missingDependencies ? withWpAdminFix(missing) : missing
      return {commandId, missing: activated ? undefined : inWpAdmin, skipUnused: true, used: projectUses(kind, config)}
    }),
    ...Object.entries(FULL_ONLY).map(([commandId, kind]) => ({commandId, missing: missingIntegration(kind, capabilities), skipUnused: true, used: projectUses(kind, config)})),
    ...Object.entries(CORE_BACKED).map(([commandId, kind]) => ({commandId, missing: undefined, skipUnused: true, used: projectUses(kind, config)})),
    // Without templates, parts or CSS, the step would only write an empty child theme.
    {commandId: 'theme:child:push', missing: missingIntegration('template', capabilities), skipUnused: true, used: projectHasChildThemeFiles(config)},
  ]
}

// On a site that cannot run `lps plugin push`, the plugin is installed and activated by hand.
function withWpAdminFix(missing: MissingIntegration): MissingIntegration {
  const [first, ...alternatives] = missing.plugins ?? []
  if (first === undefined || missing.fix !== undefined) return missing
  const or = alternatives.length > 0 ? ` (or ${alternatives.join(', ')})` : ''
  return {...missing, fix: `Install and activate ${first}${or} in wp-admin, Loopress Light does not push plugins`}
}

// "<resources>: <why> on <site>. <fix>", for the refusal and for the --skip-unsupported warning.
export function unsupportedLine(commandId: string, missing: MissingIntegration, site: string, declared: string[]): string {
  const label = PUSH_TARGETS.find((target) => target.commandId === commandId)?.label
  const fix = integrationFix(missing, declared)
  const fixSentence = fix ? ` ${fix}.` : ''
  return `${label}: ${missing.reason} on ${site}.${fixSentence}`
}

// The lines of the steps the project uses and the site can't hold.
export function blockerLines(steps: SiteStep[], site: string, declared: string[]): string[] {
  return steps.flatMap(({commandId, missing, used}) => (used && missing ? [unsupportedLine(commandId, missing, site, declared)] : []))
}

export function refusalMessage(blockers: string[]): string {
  return `Nothing was pushed, the project uses what this site can't hold:\n  ${blockers.join('\n  ')}\nPass --skip-unsupported to push everything else and leave these out.`
}
