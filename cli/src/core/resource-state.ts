import type {ResourceStateProvider} from '../ports/resource-state-provider.js'

import {RESOURCE_BEHAVIORS} from '../resources/behaviors.js'

export {omit} from '../adapters/state/json-state.js'
export {type ResourceStateProvider} from '../ports/resource-state-provider.js'

export const RESOURCE_STATE_PROVIDERS: ResourceStateProvider[] = [
  RESOURCE_BEHAVIORS.snippet.state,
  RESOURCE_BEHAVIORS.form.state,
  RESOURCE_BEHAVIORS.acf.state,
  RESOURCE_BEHAVIORS.route.state,
  RESOURCE_BEHAVIORS.hook.state,
  RESOURCE_BEHAVIORS.block.state,
  RESOURCE_BEHAVIORS.template.state,
  RESOURCE_BEHAVIORS.part.state,
  RESOURCE_BEHAVIORS.page.state,
  RESOURCE_BEHAVIORS.menu.state,
  RESOURCE_BEHAVIORS.cpt.state,
  RESOURCE_BEHAVIORS.taxonomy.state,
  RESOURCE_BEHAVIORS.meta.state,
  RESOURCE_BEHAVIORS.role.state,
  RESOURCE_BEHAVIORS.pattern.state,
  RESOURCE_BEHAVIORS.option.state,
  RESOURCE_BEHAVIORS['theme-style'].state,
]

export function getResourceStateProvider(resource: string): ResourceStateProvider {
  const provider = RESOURCE_STATE_PROVIDERS.find((candidate) => candidate.resource === resource)
  if (!provider) throw new Error(`No resource-state provider for "${resource}"`)
  return provider
}

