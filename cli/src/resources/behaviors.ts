import type {ResourceId} from '../core/resource-selection.js'
import type {ResourceBehavior} from './behavior.js'

import {ACF_BEHAVIOR} from './acf/behavior.js'
import {APP_BEHAVIOR} from './app/behavior.js'
import {BLOCK_BEHAVIOR} from './block/behavior.js'
import {CSS_BEHAVIOR, PART_BEHAVIOR, TEMPLATE_BEHAVIOR} from './child-theme/behavior.js'
import {CPT_BEHAVIOR, META_BEHAVIOR, PATTERN_BEHAVIOR, ROLE_BEHAVIOR, TAXONOMY_BEHAVIOR} from './declared-type/behavior.js'
import {COMPOSER_BEHAVIOR, PLUGIN_BEHAVIOR} from './dependencies/behavior.js'
import {FORM_BEHAVIOR} from './form/behavior.js'
import {MENU_BEHAVIOR} from './menu/behavior.js'
import {OPTION_BEHAVIOR} from './option/behavior.js'
import {PAGE_BEHAVIOR} from './page/behavior.js'
import {HOOK_BEHAVIOR, ROUTE_BEHAVIOR} from './php-files/behavior.js'
import {SNIPPET_BEHAVIOR} from './snippet/behavior.js'
import {THEME_STYLE_BEHAVIOR} from './theme-style/behavior.js'

// The behavior of each described resource, by id. Only the dispatching modules import it
// (core/resource-state.ts, core/validate-local.ts, core/rollback-materialize.ts): resources/index.ts
// and the descriptors never do, so listing the resources loads no state, validation or rollback code.
export const RESOURCE_BEHAVIORS = {
  acf: ACF_BEHAVIOR,
  app: APP_BEHAVIOR,
  block: BLOCK_BEHAVIOR,
  composer: COMPOSER_BEHAVIOR,
  cpt: CPT_BEHAVIOR,
  css: CSS_BEHAVIOR,
  form: FORM_BEHAVIOR,
  hook: HOOK_BEHAVIOR,
  menu: MENU_BEHAVIOR,
  meta: META_BEHAVIOR,
  option: OPTION_BEHAVIOR,
  page: PAGE_BEHAVIOR,
  part: PART_BEHAVIOR,
  pattern: PATTERN_BEHAVIOR,
  plugin: PLUGIN_BEHAVIOR,
  role: ROLE_BEHAVIOR,
  route: ROUTE_BEHAVIOR,
  snippet: SNIPPET_BEHAVIOR,
  taxonomy: TAXONOMY_BEHAVIOR,
  template: TEMPLATE_BEHAVIOR,
  'theme-style': THEME_STYLE_BEHAVIOR,
} as const satisfies Record<ResourceId, ResourceBehavior>
