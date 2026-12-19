import type {ResourceBehavior} from './behavior.js'

import {CPT_BEHAVIOR, META_BEHAVIOR, PATTERN_BEHAVIOR, ROLE_BEHAVIOR, TAXONOMY_BEHAVIOR} from './declared-type/behavior.js'
import {MENU_BEHAVIOR} from './menu/behavior.js'
import {HOOK_BEHAVIOR, ROUTE_BEHAVIOR} from './php-files/behavior.js'
import {SNIPPET_BEHAVIOR} from './snippet/behavior.js'

// The behavior of each described resource, by id. Only the dispatching modules import it
// (lib/resource-state.ts, lib/validate-local.ts, lib/rollback-materialize.ts): resources/index.ts
// and the descriptors never do, so listing the resources loads no state, validation or rollback code.
export const RESOURCE_BEHAVIORS = {
  cpt: CPT_BEHAVIOR,
  hook: HOOK_BEHAVIOR,
  menu: MENU_BEHAVIOR,
  meta: META_BEHAVIOR,
  pattern: PATTERN_BEHAVIOR,
  role: ROLE_BEHAVIOR,
  route: ROUTE_BEHAVIOR,
  snippet: SNIPPET_BEHAVIOR,
  taxonomy: TAXONOMY_BEHAVIOR,
} as const satisfies Record<string, ResourceBehavior>
