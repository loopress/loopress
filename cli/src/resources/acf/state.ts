import {join} from 'node:path'
import pMap from 'p-map'

import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {omit, readJson} from '../../adapters/state/json-state.js'
import {isNotFoundError, SITE_REQUEST_CONCURRENCY, type WpClient} from '../../adapters/wordpress/wp-client.js'
import {ACF_OBJECT_TYPES, acfEndpoint, acfNormalizeEndpoint, type AcfObjectType, getAcfKey, withDefaultBindings} from './format.js'

// ACF's export JSON carries `modified` (a unix timestamp bumped on every save in wp-admin).
export const ACF_VOLATILE_KEYS = ['modified'] as const

// An object as the state holds it, for both sides of a comparison.
export function canonicalAcf(object: Record<string, unknown>): unknown {
  return withDefaultBindings(omit(object, ACF_VOLATILE_KEYS))
}

// ACF's export JSON is large, deeply nested, and versioned by ACF itself; `key` is the stable
// identity and the whole object (minus the `modified` timestamp) is compared. Ids are
// namespaced by object type (`field-groups/group_x`) since keys are only unique within a type.
// The site stores every setting, defaults included, while a hand- or agent-written file holds
// only what its author wrote: given the site, the local side is what the site would store
// (ACF's own normalization, nothing saved), or every such file would read as drift forever.
export async function normalizeAcf(wp: WpClient, type: AcfObjectType, objects: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
  try {
    return await wp.post<Array<Record<string, unknown>>>(acfNormalizeEndpoint(type), {objects})
  } catch (error) {
    // A plugin older than the route: compared as written, as before it existed.
    if (isNotFoundError(error)) return objects
    throw error
  }
}

export const acfStateProvider: ResourceStateProvider = {
  dirKind: 'acf',
  fileExtension: '.json',
  async local(dir, onWarn, wp) {
    const state: ResourceState = new Map()
    // One type after another: the warnings come out grouped by type.
    await pMap(ACF_OBJECT_TYPES, async (type) => {
      const files = await loadFiles<Record<string, unknown>>(join(dir, type), {
        extension: '.json',
        onSkip: onWarn,
        parse: readJson,
      })
      const objects = wp && files.length > 0 ? await normalizeAcf(wp, type, files) : files
      for (const object of objects) {
        const key = getAcfKey(object)
        if (key !== null) state.set(`${type}/${key}`, canonicalAcf(object))
      }
    }, {concurrency: 1})

    return state
  },
  async remote(wp) {
    const state: ResourceState = new Map()
    const lists = await pMap(ACF_OBJECT_TYPES, async (type) => ({objects: await wp.get<Array<Record<string, unknown>>>(acfEndpoint(type)), type}), {concurrency: SITE_REQUEST_CONCURRENCY})
    for (const {objects, type} of lists) {
      for (const object of objects) {
        const key = getAcfKey(object)
        if (key !== null) state.set(`${type}/${key}`, canonicalAcf(object))
      }
    }

    return state
  },
  resource: 'acf',
  title: 'ACF',
}
