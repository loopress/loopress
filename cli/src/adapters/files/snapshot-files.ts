import {mkdir, writeFile} from 'node:fs/promises'
import {dirname} from 'node:path'

import {isRecord} from '../../utils/narrow.js'

// What rollback-materialize.ts and a resource's own materializer (resources/<id>/rollback.ts)
// share. Here, not in rollback-materialize.ts, so a resource does not import the module that
// dispatches to it.

// Writes one snapshot entry back to `dir` in the layout `<resource> pull` produces. `payload` is
// the snapshot's, see ResourceStateProvider.snapshotPayload.
export type Materializer = (id: string, value: unknown, dir: string, payload?: Record<string, unknown>) => Promise<void>

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), {recursive: true})
  await writeFile(path, JSON.stringify(value, null, 2) + '\n')
}

// A snapshot entry that should be an object: anything else is a corrupted snapshot file.
export function snapshotRecord(id: string, value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`Snapshot entry "${id}" is not an object.`)
  return value
}
