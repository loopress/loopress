import {fileInside} from '../../adapters/files/file-tree.js'
import {type Materializer, writeJson} from '../../adapters/files/snapshot-files.js'
import {themeStylesFileName} from './format.js'

// id is the stylesheet slug; value is `{settings, styles}` (canonicalGlobalStyles' shape).
export const materializeThemeStyles: Materializer = async (id, value, dir) => {
  await writeJson(fileInside(dir, themeStylesFileName(id)), value)
}
