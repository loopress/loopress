import type {ResourceDescriptor} from './descriptor.js'

import {ACF} from './acf/descriptor.js'
import {BLOCK} from './block/descriptor.js'
import {CPT, META, PATTERN, ROLE, TAXONOMY} from './declared-type/descriptor.js'
import {FORM} from './form/descriptor.js'
import {MENU} from './menu/descriptor.js'
import {OPTION} from './option/descriptor.js'
import {PAGE} from './page/descriptor.js'
import {HOOK, ROUTE} from './php-files/descriptor.js'
import {SNIPPET} from './snippet/descriptor.js'
import {THEME_STYLE} from './theme-style/descriptor.js'

export {ACF} from './acf/descriptor.js'
export {BLOCK} from './block/descriptor.js'
export {CPT, META, PATTERN, ROLE, TAXONOMY} from './declared-type/descriptor.js'
export {FORM} from './form/descriptor.js'
export {MENU} from './menu/descriptor.js'
export {OPTION} from './option/descriptor.js'
export {PAGE} from './page/descriptor.js'
export {HOOK, ROUTE} from './php-files/descriptor.js'
export {SNIPPET} from './snippet/descriptor.js'
export {THEME_STYLE} from './theme-style/descriptor.js'

// The resources described so far, in push order. The others still have their entries written by
// hand in each registry: test/resources/registry.test.ts checks these ones agree.
export const RESOURCES: readonly ResourceDescriptor[] = [
  CPT,
  TAXONOMY,
  META,
  ROLE,
  ACF,
  ROUTE,
  HOOK,
  BLOCK,
  FORM,
  PATTERN,
  THEME_STYLE,
  PAGE,
  MENU,
  OPTION,
  SNIPPET,
]

// The `PUSH_TARGETS` entry of a resource.
export function pushTarget(resource: ResourceDescriptor): {commandId: string; id: string; label: string} {
  return {commandId: resource.push.commandId, id: resource.id, label: resource.push.label}
}
