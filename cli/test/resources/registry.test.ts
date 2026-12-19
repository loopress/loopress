import {existsSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'

import type {ResourceBehavior} from '../../src/resources/behavior.js'
import type {ResourceDescriptor} from '../../src/resources/descriptor.js'

import {resolveResourceDir, RESOURCE_DIR_DEFAULTS, type ResourceDirKind} from '../../src/adapters/files/resource-dirs.js'
import {commandNeedsCapabilities} from '../../src/adapters/wordpress/capabilities.js'
import {PUSH_TARGETS} from '../../src/core/push-site-steps.js'
import {RESOURCE_IDS} from '../../src/core/resource-selection.js'
import {getResourceStateProvider, RESOURCE_STATE_PROVIDERS} from '../../src/core/resource-state.js'
import {RESOURCE_BEHAVIORS} from '../../src/resources/behaviors.js'
import {RESOURCES} from '../../src/resources/index.js'

const COMMANDS = join(dirname(fileURLToPath(import.meta.url)), '../../src/commands')

// Not compared by `lps diff`: composer is compared on its own (core/diff-command.ts), plugins are
// not, css only has its hashes in the child theme snapshot.
const NOT_DIFFED = ['plugin', 'composer', 'css']

function behaviorOf(id: (typeof RESOURCES)[number]['id']): ResourceBehavior {
  return RESOURCE_BEHAVIORS[id]
}

const cases = RESOURCES.map((resource) => [resource.id, resource as ResourceDescriptor, behaviorOf(resource.id)] as const)

// The registries that list every resource agree with each descriptor.
describe.each(cases)('%s descriptor', (id, resource, behavior) => {
  it('has a behavior', () => {
    expect(behavior).toBeDefined()
  })

  it('is selectable with --only and --skip', () => {
    expect(RESOURCE_IDS).toContain(id)
  })

  it('is a push target when it has its own push step', () => {
    const target = PUSH_TARGETS.find((candidate) => candidate.id === id)
    expect(target).toEqual(resource.push && {commandId: resource.push.commandId, id, label: resource.push.label})
  })

  it.runIf(resource.push)('is pushed by a command that exists, which checks the site when its availability says so', () => {
    const commandId = resource.push?.commandId ?? ''
    const file = `${join(COMMANDS, ...commandId.split(':'))}.ts`
    expect(existsSync(file)).toBe(true)
    expect(commandNeedsCapabilities(commandId)).toBe(resource.availability !== 'core')
  })

  it.runIf(!NOT_DIFFED.includes(id))('has its state provider registered under its id, its directory kind', () => {
    expect(getResourceStateProvider(id)).toBe(behavior.state)
    expect(behavior.state?.resource).toBe(id)
    expect(behavior.state?.dirKind).toBe(id)
  })

  it.runIf(resource.directory)('resolves its directory from the default and from loopress.json', () => {
    const kind = id as ResourceDirKind
    expect(RESOURCE_DIR_DEFAULTS).toHaveProperty(id, resource.directory?.default)
    // join(): `theme/templates` resolves to `theme\\templates` on Windows.
    expect(resolveResourceDir(kind, {})).toBe(join(resource.directory?.default ?? ''))
    expect(resolveResourceDir(kind, {[resource.directory?.configKey ?? '']: 'custom'})).toBe('custom')
  })

  it('is validated from its directory or, without one, from its config', () => {
    expect(behavior.validate !== undefined && behavior.validateConfig !== undefined).toBe(false)
    expect(behavior.validateConfig !== undefined && resource.directory !== undefined).toBe(false)
  })
})

describe('RESOURCES', () => {
  it('is the --only / --skip ids, in push order', () => {
    expect(RESOURCES.map((resource) => resource.id)).toEqual([...RESOURCE_IDS])
  })

  it('has a behavior for each descriptor and no other', () => {
    const byName = (a: string, b: string): number => a.localeCompare(b)
    expect(Object.keys(RESOURCE_BEHAVIORS).toSorted(byName)).toEqual([...RESOURCE_IDS].toSorted(byName))
  })

  it('compares in `lps diff` every resource but the ones listed', () => {
    const diffed = new Set(RESOURCE_STATE_PROVIDERS.map((provider) => provider.resource))
    expect(RESOURCE_IDS.filter((id) => !diffed.has(id))).toEqual(NOT_DIFFED)
  })

  // Without its own push step, a resource is pushed by another one's: part and css by template.
  it('lists without a push step only the child theme files', () => {
    expect(RESOURCES.filter((resource: ResourceDescriptor) => !resource.push).map((resource) => resource.id)).toEqual(['part', 'css'])
  })
})
