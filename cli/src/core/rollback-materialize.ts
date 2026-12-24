import {mkdir} from 'node:fs/promises'
import pMap from 'p-map'

import type {Materializer} from '../adapters/files/snapshot-files.js'
import type {ResourceBehavior} from '../resources/behavior.js'

import {RESOURCE_BEHAVIORS} from '../resources/behaviors.js'

const MATERIALIZERS: Record<string, Materializer> = Object.fromEntries(
  Object.entries<ResourceBehavior>(RESOURCE_BEHAVIORS).flatMap(([id, {rollback}]) => (rollback && 'materialize' in rollback ? [[id, rollback.materialize]] : [])),
)

// Writes a snapshot's state back to `dir` in the exact on-disk layout `<resource> pull` would
// have produced, so the existing `<resource> push` command can push it unmodified: a rollback
// is push() applied to an archived state instead of the current local files.
export async function materializeSnapshot(resource: string, state: Record<string, unknown>, dir: string, payload?: Record<string, unknown>): Promise<void> {
  const materialize = MATERIALIZERS[resource]
  if (!materialize) throw new Error(`Rollback is not supported for "${resource}".`)

  await mkdir(dir, {recursive: true})
  await pMap(Object.entries(state), ([id, value]) => materialize(id, value, dir, payload), {concurrency: 1})
}
