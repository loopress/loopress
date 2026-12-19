import type {ResourceStateProvider} from '../ports/resource-state-provider.js'
import type {ResourceBehavior} from '../resources/behavior.js'

import {RESOURCE_BEHAVIORS} from '../resources/behaviors.js'
import {RESOURCES} from '../resources/index.js'

export {omit} from '../adapters/state/json-state.js'
export {type ResourceStateProvider} from '../ports/resource-state-provider.js'

// Plugins and Composer have a state, but only for their rollback to compare (the lockfile): `lps
// diff` compares composer.json on its own and has nothing to compare for plugins.
const ROLLBACK_ONLY_STATE: ReadonlySet<string> = new Set(['composer', 'plugin'])

// What `lps diff`, the push preview and the snapshots read: every resource whose behavior has a
// state, so a new resource is compared as soon as its behavior is registered.
export const RESOURCE_STATE_PROVIDERS: ResourceStateProvider[] = RESOURCES.flatMap(({id}) => {
  const {state}: ResourceBehavior = RESOURCE_BEHAVIORS[id]
  return state && !ROLLBACK_ONLY_STATE.has(id) ? [state] : []
})

export function getResourceStateProvider(resource: string): ResourceStateProvider {
  const provider = RESOURCE_STATE_PROVIDERS.find((candidate) => candidate.resource === resource)
  if (!provider) throw new Error(`No resource-state provider for "${resource}"`)
  return provider
}

