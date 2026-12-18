import type {ResourceDescriptor} from './descriptor.js'

import {CPT, META, PATTERN, ROLE, TAXONOMY} from './declared-type/descriptor.js'
import {MENU} from './menu/descriptor.js'
import {HOOK, ROUTE} from './php-files/descriptor.js'
import {SNIPPET} from './snippet/descriptor.js'

export {CPT, META, PATTERN, ROLE, TAXONOMY} from './declared-type/descriptor.js'
export {MENU} from './menu/descriptor.js'
export {HOOK, ROUTE} from './php-files/descriptor.js'
export {SNIPPET} from './snippet/descriptor.js'

// The resources described so far, in push order. The others still have their entries written by
// hand in each registry: test/resources/registry.test.ts checks these ones agree.
export const RESOURCES: readonly ResourceDescriptor[] = [CPT, TAXONOMY, META, ROLE, ROUTE, HOOK, PATTERN, MENU, SNIPPET]

// The `PUSH_TARGETS` entry of a resource.
export function pushTarget(resource: ResourceDescriptor): {commandId: string; id: string; label: string} {
  return {commandId: resource.push.commandId, id: resource.id, label: resource.push.label}
}
