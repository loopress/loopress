import type {LoopressLocalConfig} from '../adapters/files/loopress-config.js'

import {projectHasChildThemeFiles, projectUses, type ResourceDirKind} from '../adapters/files/resource-dirs.js'
import {integrationFix, type MissingIntegration, missingIntegration, missingModule, type SiteCapabilities} from '../adapters/wordpress/capabilities.js'
import {ACF, APP, BLOCK, COMPOSER, CPT, FORM, HOOK, MENU, META, OPTION, PAGE, PATTERN, PLUGIN, pushTarget, RESOURCES, ROLE, ROUTE, SNIPPET, TAXONOMY, TEMPLATE} from '../resources/index.js'
import {pinActive} from '../types/plugin.js'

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
const PLUGIN_BACKED: Record<string, ResourceDirKind> = {[ACF.push.commandId]: ACF.id, [FORM.push.commandId]: FORM.id, [SNIPPET.push.commandId]: SNIPPET.id}

// Features of Loopress Full only: on Light, skipped while the project doesn't use them, refused
// upfront when it does. Like every other resource, skipped when the project doesn't use them.
const FULL_ONLY: Record<string, ResourceDirKind> = {[ROUTE.push.commandId]: ROUTE.id, [BLOCK.push.commandId]: BLOCK.id, [HOOK.push.commandId]: HOOK.id, [APP.push.commandId]: APP.id, [PAGE.push.commandId]: PAGE.id, [PATTERN.push.commandId]: PATTERN.id}

// Always available on the site: nothing to refuse, but a project without the resource's
// directory has nothing to push, so the step is skipped instead of running on an empty directory.
const CORE_BACKED: Record<string, ResourceDirKind> = {[CPT.push.commandId]: CPT.id, [MENU.push.commandId]: MENU.id, [META.push.commandId]: META.id, [OPTION.push.commandId]: OPTION.id, [ROLE.push.commandId]: ROLE.id, [TAXONOMY.push.commandId]: TAXONOMY.id}

// The `lps push` steps, in push order (RESOURCES). `template` covers templates, parts and CSS.
export const PUSH_TARGETS: PushTarget[] = RESOURCES.flatMap((resource) => pushTarget(resource))

const PUSH_LABELS = Object.fromEntries(PUSH_TARGETS.map(({commandId, label}) => [commandId, label]))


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
  if (!hasComposerJson) skips.set(COMPOSER.push.commandId, notConfigured)
  if (declaredPlugins.length === 0) skips.set(PLUGIN.push.commandId, notConfigured)

  // Installed and activated by this run's first step, before the steps that need them: a fresh
  // site (CI, a new staging) gets ACF from loopress.json and its field groups in one push.
  // Not on Loopress Light: it has no plugin push, so nothing gets activated and the hint names
  // what the user can do there instead.
  const missingDependencies = missingModule('dependencies', 'plugins and Composer', capabilities)
  const activatesPlugins = pluginPushSelected && !missingDependencies
  const activePlugins = new Set(Object.entries(config.plugins ?? {}).filter(([, pin]) => pinActive(pin)).map(([slug]) => slug))
  return [
    ...[PLUGIN.push.commandId, COMPOSER.push.commandId].map((commandId) => ({commandId, missing: missingDependencies, skipUnused: false, used: !skips.has(commandId)})),
    ...Object.entries(PLUGIN_BACKED).map(([commandId, kind]) => {
      const missing = missingIntegration(kind, capabilities)
      // Not missing when one of the plugins that would provide it is activated earlier in the run.
      const activated = missing !== undefined && activatesPlugins && missing.plugins?.some((slug) => activePlugins.has(slug)) === true
      // A dry run activates nothing, so the site can't preview this step yet.
      if (activated && dryRun) skips.set(commandId, {note: `${missing.reason} until this push activates it, skipped`, status: 'skipped'})
      const inWpAdmin = missing && missingDependencies ? withWpAdminFix(missing) : missing
      return {commandId, missing: activated ? undefined : inWpAdmin, skipUnused: true, used: projectUses(kind, config)}
    }),
    ...Object.entries(FULL_ONLY).map(([commandId, kind]) => ({commandId, missing: missingIntegration(kind, capabilities), skipUnused: true, used: projectUses(kind, config)})),
    ...Object.entries(CORE_BACKED).map(([commandId, kind]) => ({commandId, missing: undefined, skipUnused: true, used: projectUses(kind, config)})),
    // Without templates, parts or CSS, the step would only write an empty child theme.
    {commandId: TEMPLATE.push.commandId, missing: missingIntegration(TEMPLATE.id, capabilities), skipUnused: true, used: projectHasChildThemeFiles(config)},
  ]
}

// On a site that cannot run `lps plugin push`, the plugin is installed and activated by hand.
function withWpAdminFix(missing: MissingIntegration): MissingIntegration {
  if (missing.fix !== undefined) return missing
  // `X (or Y)`: what has no fix of its own names the plugins that would provide it.
  const plugins = [missing.plugins].flat().map((plugin, index) => (index === 0 ? plugin : `(or ${plugin})`)).join(' ')
  return {...missing, fix: `Install and activate ${plugins} in wp-admin, Loopress Light does not push plugins`}
}

// "<resources>: <why> on <site>. <fix>", for the refusal and for the --skip-unsupported warning.
export function unsupportedLine(commandId: string, missing: MissingIntegration, site: string, declared: string[]): string {
  const fix = integrationFix(missing, declared)
  const fixSentence = fix ? ` ${fix}.` : ''
  return `${PUSH_LABELS[commandId]}: ${missing.reason} on ${site}.${fixSentence}`
}

// The lines of the steps the project uses and the site can't hold.
export function blockerLines(steps: SiteStep[], site: string, declared: string[]): string[] {
  return steps.flatMap(({commandId, missing, used}) => (used && missing ? [unsupportedLine(commandId, missing, site, declared)] : []))
}

export function refusalMessage(blockers: string[]): string {
  return `Nothing was pushed, the project uses what this site can't hold:\n  ${blockers.join('\n  ')}\nPass --skip-unsupported to push everything else and leave these out.`
}
