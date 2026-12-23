import {fileInside} from '../../adapters/files/file-tree.js'
import {type Materializer, snapshotRecord, writeJson} from '../../adapters/files/snapshot-files.js'
import {getAcfKey} from './format.js'

// id is `<type>/<key>` (see resources/acf/state.ts); value is the whole ACF export object (minus
// `modified`), already carrying its own `key`.
export const materializeAcf: Materializer = async (id, value, dir) => {
  const separator = id.indexOf('/')
  const type = id.slice(0, separator)
  const data = snapshotRecord(id, value)
  const key = getAcfKey(data) ?? id.slice(separator + 1)
  await writeJson(fileInside(dir, `${type}/${key}.json`), data)
}
