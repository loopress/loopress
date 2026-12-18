import {existsSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'

import {commandResourceKind} from '../../src/lib/capabilities.js'
import {PUSH_TARGETS} from '../../src/lib/push-site-steps.js'
import {RESOURCE_IDS} from '../../src/lib/resource-selection.js'
import {getResourceStateProvider, RESOURCE_STATE_PROVIDERS} from '../../src/lib/resource-state.js'
import {RESOURCE_BEHAVIORS} from '../../src/resources/behaviors.js'
import {RESOURCES} from '../../src/resources/index.js'
import {resolveResourceDir, RESOURCE_DIR_DEFAULTS} from '../../src/utils/resource-dirs.js'

// The resources whose registry entries are still written by hand. Shrinks to empty as each one
// gets a descriptor: a new resource must land in one list or the other, or the test below fails.
const NOT_YET_DESCRIBED = [
  'acf',
  'block',
  'composer',
  'css',
  'form',
  'option',
  'page',
  'part',
  'plugin',
  'template',
  'theme-style',
]

const COMMANDS = join(dirname(fileURLToPath(import.meta.url)), '../../src/commands')

const DESCRIBED = RESOURCES.map((resource) => resource.id)

// The registries that list every resource agree with each described resource.
describe.each(RESOURCES.map((resource) => [resource.id, resource] as const))('%s descriptor', (id, resource) => {
  const behavior = RESOURCE_BEHAVIORS[id as keyof typeof RESOURCE_BEHAVIORS]

  it('has a behavior', () => {
    expect(behavior).toBeDefined()
  })

  it('is selectable with --only and --skip', () => {
    expect(RESOURCE_IDS).toContain(resource.id)
  })

  it('is a push target', () => {
    expect(PUSH_TARGETS).toContainEqual({commandId: resource.push.commandId, id: resource.id, label: resource.push.label})
  })

  it('is pushed by a command that exists', () => {
    const segments = resource.push.commandId.split(':')
    expect(existsSync(`${join(COMMANDS, ...segments)}.ts`)).toBe(true)
  })

  it('has its state provider registered under its id, its directory kind', () => {
    expect(getResourceStateProvider(resource.id)).toBe(behavior.state)
    expect(behavior.state.resource).toBe(resource.id)
    expect(behavior.state.dirKind).toBe(resource.id)
  })

  it('resolves its directory from the default and from loopress.json', () => {
    expect(RESOURCE_DIR_DEFAULTS).toHaveProperty(resource.id, resource.directory.default)
    expect(resolveResourceDir(behavior.state.dirKind, {})).toBe(resource.directory.default)
    expect(resolveResourceDir(behavior.state.dirKind, {[resource.directory.configKey]: 'custom'})).toBe('custom')
  })

  it('names the site requirement its availability says', () => {
    expect(commandResourceKind(resource.push.commandId) !== undefined).toBe(resource.availability !== 'core')
  })
})

describe('RESOURCES', () => {
  it('follows the push order', () => {
    const positions = RESOURCES.map((resource) => PUSH_TARGETS.findIndex((target) => target.id === resource.id))
    expect(positions).toEqual(positions.toSorted((a, b) => a - b))
  })

  it('has a behavior for each descriptor and no other', () => {
    const byName = (a: string, b: string): number => a.localeCompare(b)
    expect(Object.keys(RESOURCE_BEHAVIORS).toSorted(byName)).toEqual(DESCRIBED.toSorted(byName))
  })

  // The reverse of the checks above: an id a registry lists is either described or listed as not
  // yet described, so a new resource cannot be added to the registries and forgotten here.
  it.each([
    ['RESOURCE_IDS', RESOURCE_IDS],
    ['PUSH_TARGETS', PUSH_TARGETS.map((target) => target.id)],
    ['RESOURCE_STATE_PROVIDERS', RESOURCE_STATE_PROVIDERS.map((provider) => provider.resource)],
  ])('describes or lists every id of %s', (_name, ids) => {
    const unknown = ids.filter((id) => !DESCRIBED.includes(id) && !NOT_YET_DESCRIBED.includes(id))
    expect(unknown).toEqual([])
  })

  it('lists as not yet described only ids a registry knows and no descriptor covers', () => {
    const known = new Set<string>([...RESOURCE_IDS, ...PUSH_TARGETS.map((target) => target.id)])
    expect(NOT_YET_DESCRIBED.filter((id) => !known.has(id) || DESCRIBED.includes(id))).toEqual([])
  })
})
