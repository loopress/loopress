import {type Materializer, snapshotRecord} from '../../adapters/files/snapshot-files.js'
import {writeBlock} from './format.js'

// id is the slug, value the folder's files (file name => text).
export const materializeBlock: Materializer = async (id, value, dir) => {
  const files = snapshotRecord(id, value)
  await writeBlock(dir, {files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, String(content)])), slug: id})
}
