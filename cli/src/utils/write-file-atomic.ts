import {writeFile} from 'node:fs/promises'

import {renameWithRetry} from './rename-retry.js'

// A write cut short (a kill, a full disk) leaves `path` as it was, never truncated.
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  const temporary = `${path}.tmp`
  await writeFile(temporary, content)
  await renameWithRetry(temporary, path)
}
