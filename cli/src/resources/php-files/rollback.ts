import {mkdir, writeFile} from 'node:fs/promises'
import {dirname} from 'node:path'

import type {Materializer} from '../../adapters/files/snapshot-files.js'

import {fileInside} from '../../adapters/files/file-tree.js'

// id is the filename (possibly nested, `/`-joined); value is the raw PHP file text.
export const materializePhpFile: Materializer = async (id, value, dir) => {
  const filePath = fileInside(dir, `${id}.php`)
  await mkdir(dirname(filePath), {recursive: true})
  await writeFile(filePath, String(value))
}
