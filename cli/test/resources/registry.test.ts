import {describe, expect, it} from 'vitest'

import {commandResourceKind} from '../../src/lib/capabilities.js'
import {PUSH_TARGETS} from '../../src/lib/push-site-steps.js'
import {RESOURCE_IDS} from '../../src/lib/resource-selection.js'
import {getResourceStateProvider} from '../../src/lib/resource-state.js'
import {RESOURCES} from '../../src/resources/index.js'
import {resolveResourceDir, RESOURCE_DIR_DEFAULTS} from '../../src/utils/resource-dirs.js'

// The registries that list every resource agree with each described resource.
describe.each(RESOURCES.map((resource) => [resource.id, resource] as const))('%s descriptor', (_id, resource) => {
  it('is selectable with --only and --skip', () => {
    expect(RESOURCE_IDS).toContain(resource.id)
  })

  it('is a push target', () => {
    expect(PUSH_TARGETS).toContainEqual({commandId: resource.push.commandId, id: resource.id, label: resource.push.label})
  })

  it('has its state provider registered under its id and directory', () => {
    expect(getResourceStateProvider(resource.id)).toBe(resource.state)
    expect(resource.state.dirKind).toBe(resource.directory.kind)
  })

  it('resolves its directory from the default and from loopress.json', () => {
    expect(RESOURCE_DIR_DEFAULTS).toHaveProperty(resource.directory.kind, resource.directory.default)
    expect(resolveResourceDir(resource.state.dirKind, {})).toBe(resource.directory.default)
    expect(resolveResourceDir(resource.state.dirKind, {[resource.directory.configKey]: 'custom'})).toBe('custom')
  })

  it('names the site requirement its availability says', () => {
    expect(commandResourceKind(`${resource.id}:push`) !== undefined).toBe(resource.availability !== 'core')
  })
})

describe('RESOURCES', () => {
  it('follows the push order', () => {
    const positions = RESOURCES.map((resource) => PUSH_TARGETS.findIndex((target) => target.id === resource.id))
    expect(positions).toEqual(positions.toSorted((a, b) => a - b))
  })
})
