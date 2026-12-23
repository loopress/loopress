import {fileInside} from '../../adapters/files/file-tree.js'
import {type Materializer, snapshotRecord, writeJson} from '../../adapters/files/snapshot-files.js'
import {toSlug} from '../../utils/to-slug.js'
import {getFormId, getFormTitle} from './format.js'

// value is the whole form JSON (minus `modified`/`modified_gmt`), the same shape `form pull`
// writes verbatim; `form push` re-sends it as-is.
export const materializeForm: Materializer = async (id, value, dir) => {
  const data = snapshotRecord(id, value)
  const formId = getFormId(data) ?? Number(id)
  const slug = toSlug(getFormTitle(data), 'untitled')
  await writeJson(fileInside(dir, `${formId}-${slug}.json`), data)
}
