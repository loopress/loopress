import type {ResourceBehavior} from './behavior.js'

import {MENU_BEHAVIOR} from './menu/behavior.js'
import {SNIPPET_BEHAVIOR} from './snippet/behavior.js'

// The behavior of each described resource, by id. Only the dispatching modules import it
// (lib/resource-state.ts, lib/validate-local.ts, lib/rollback-materialize.ts): resources/index.ts
// and the descriptors never do, so listing the resources loads no state, validation or rollback code.
export const RESOURCE_BEHAVIORS = {
  menu: MENU_BEHAVIOR,
  snippet: SNIPPET_BEHAVIOR,
} as const satisfies Record<string, ResourceBehavior>
