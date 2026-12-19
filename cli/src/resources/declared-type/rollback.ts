import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {type Materializer, snapshotRecord} from '../../adapters/files/snapshot-files.js'
import {type DeclaredTypeSpec, fileExtension, formatDeclaredFile} from '../../core/declared-type-format.js'

// id is the slug, value the bare register_*() arguments (declaredTypeStateProvider), written in
// the spec's file format like `<resource> pull` does.
export function declaredTypeMaterializer(spec: DeclaredTypeSpec): Materializer {
  return async (id, value, dir) => {
    await writeFile(join(dir, `${id}${fileExtension(spec)}`), formatDeclaredFile(spec, snapshotRecord(id, value)))
  }
}
