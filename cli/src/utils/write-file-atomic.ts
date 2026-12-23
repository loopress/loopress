import {randomUUID} from 'node:crypto'
import {rm, writeFile} from 'node:fs/promises'

import {renameWithRetry} from './rename-retry.js'

// A write cut short (a kill, a full disk) leaves `path` as it was, never truncated.
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  // A name of its own, never one the project may already hold (`form.json.tmp`).
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, content, {flag: 'wx'})
    await renameWithRetry(temporary, path)
  } finally {
    await rm(temporary, {force: true})
  }
}
