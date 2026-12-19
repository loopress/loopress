import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import type {Materializer} from '../../adapters/files/snapshot-files.js'

// id is the filename (possibly nested, `/`-joined); value is the raw PHP file text.
export const materializePhpFile: Materializer = async (id, value, dir) => {
  const filePath = join(dir, `${id}.php`)
  await mkdir(dirname(filePath), {recursive: true})
  await writeFile(filePath, String(value))
}
