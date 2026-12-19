import type {ResourceDescriptor} from './descriptor.js'

import {ACF} from './acf/descriptor.js'
import {APP} from './app/descriptor.js'
import {BLOCK} from './block/descriptor.js'
import {CSS, PART, TEMPLATE} from './child-theme/descriptor.js'
import {CPT, META, PATTERN, ROLE, TAXONOMY} from './declared-type/descriptor.js'
import {COMPOSER, PLUGIN} from './dependencies/descriptor.js'
import {FORM} from './form/descriptor.js'
import {MENU} from './menu/descriptor.js'
import {OPTION} from './option/descriptor.js'
import {PAGE} from './page/descriptor.js'
import {HOOK, ROUTE} from './php-files/descriptor.js'
import {SNIPPET} from './snippet/descriptor.js'
import {THEME_STYLE} from './theme-style/descriptor.js'

export {ACF} from './acf/descriptor.js'
export {APP} from './app/descriptor.js'
export {BLOCK} from './block/descriptor.js'
export {CSS, PART, TEMPLATE} from './child-theme/descriptor.js'
export {CPT, META, PATTERN, ROLE, TAXONOMY} from './declared-type/descriptor.js'
export {COMPOSER, PLUGIN} from './dependencies/descriptor.js'
export {FORM} from './form/descriptor.js'
export {MENU} from './menu/descriptor.js'
export {OPTION} from './option/descriptor.js'
export {PAGE} from './page/descriptor.js'
export {HOOK, ROUTE} from './php-files/descriptor.js'
export {SNIPPET} from './snippet/descriptor.js'
export {THEME_STYLE} from './theme-style/descriptor.js'

// Every resource, in push order: the `--only` / `--skip` ids (RESOURCE_IDS) and the `lps push`
// steps (PUSH_TARGETS) follow it. Dependency-ish order: code first (plugins, composer), then the
// ACF definitions content relies on, then content itself.
export const RESOURCES = [
  PLUGIN,
  COMPOSER,
  // Before ACF: a field group's location rule can target a Loopress post type or taxonomy.
  CPT,
  TAXONOMY,
  META,
  ROLE,
  ACF,
  ROUTE,
  HOOK,
  // Before templates and pages, which place them (`wp:loopress/<slug>`).
  BLOCK,
  FORM,
  // Before templates and pages, which can reference them (`wp:pattern`).
  PATTERN,
  // Before pages: WordPress refuses a page whose `template` it doesn't know yet. One step for
  // the three, the child theme push.
  TEMPLATE,
  PART,
  CSS,
  // Belong to whichever theme is active, so right after its templates. Theme versions stay out:
  // installing or removing themes is `lps theme push`'s call.
  THEME_STYLE,
  // Before pages: a page embeds an app with a shortcode. The same step as `lps app push`, build
  // included (`--skip app` for a CI that builds elsewhere).
  APP,
  PAGE,
  MENU,
  OPTION,
  SNIPPET,
] as const satisfies readonly ResourceDescriptor[]

// The `PUSH_TARGETS` entry of a resource, none for one another step pushes.
export function pushTarget(resource: ResourceDescriptor): Array<{commandId: string; id: string; label: string}> {
  return resource.push ? [{commandId: resource.push.commandId, id: resource.id, label: resource.push.label}] : []
}
