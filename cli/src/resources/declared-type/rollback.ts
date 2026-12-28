import {writeFile} from 'node:fs/promises'

import {fileInside} from '../../adapters/files/file-tree.js'
import {type Materializer, snapshotRecord} from '../../adapters/files/snapshot-files.js'
import {type DeclaredTypeSpec, fileExtension, formatDeclaredFile} from '../../core/declared-type-format.js'
import {unknownKeys} from '../../utils/unknown-keys.js'

// id is the slug, value the bare register_*() arguments (declaredTypeStateProvider), written in
// the spec's file format like `<resource> pull` does.
export function declaredTypeMaterializer(spec: DeclaredTypeSpec): Materializer {
  return async (id, value, dir) => {
    let args = snapshotRecord(id, value)
    // A snapshot taken before unknown keys were refused: the site ignores them, the push would not.
    if (spec.keys?.refuse) {
      const unknown = new Set(unknownKeys(args, spec.keys.known))
      args = Object.fromEntries(Object.entries(args).filter(([key]) => !unknown.has(key)))
    }

    await writeFile(fileInside(dir, `${id}${fileExtension(spec)}`), formatDeclaredFile(spec, args))
  }
}
