import {readFile} from 'node:fs/promises'
import {extname, join} from 'node:path'

import {errorMessage} from '../../utils/narrow.js'
import {readdirTolerant, walkFiles} from './readdir-tolerant.js'

// Loads every `<extension>` file of a directory through `parse`. One file is read in
// isolation: a corrupted or hand-broken file (unreadable, bad JSON, failed validation) must
// only skip that file, never abort loading the rest of the directory, so `parse` throwing is
// reported through `onSkip` and the loop moves on. ENOENT on the directory itself means
// "nothing to load", not an error.
export async function loadFiles<T>(
  dir: string,
  options: {
    // With the leading dot (e.g. '.json').
    extension: string
    onSkip(message: string): void
    // Parse and validate one file's raw content; throw to skip it. filePath is the full path
    // (dir + any subdirectories when recursive: true), callers derive an identity from it.
    parse(raw: string, filePath: string): T
    // Defaults to false: a flat directory listing, the existing behavior every resource type
    // other than api relies on.
    recursive?: boolean
  },
): Promise<T[]> {
  const entries = options.recursive ? await walkFiles(dir) : await readdirTolerant(dir)
  const filePaths = entries.filter((entry) => extname(entry) === options.extension).map((entry) => join(dir, entry))

  const results = await Promise.all(
    filePaths.map(async (filePath) => {
      try {
        return {item: options.parse(decodeUtf8(await readFile(filePath)), filePath)}
      } catch (error) {
        return {skip: `Skipping "${filePath}": ${errorMessage(error)}`}
      }
    }),
  )

  // Reported in file order, as the files are listed.
  const items: T[] = []
  for (const result of results) {
    if ('skip' in result) options.onSkip(result.skip)
    else items.push(result.item)
  }

  return items
}

// Fatal on an invalid byte: read with 'utf8', a latin1 `\xe9` became U+FFFD in what was pushed,
// and `diff` compared the same lossy text on both sides, so the change went unseen. ignoreBOM
// keeps a byte order mark in the text, as 'utf8' did.
const UTF8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})

export function decodeUtf8(bytes: Uint8Array): string {
  try {
    return UTF8.decode(bytes)
  } catch {
    throw new Error('not valid UTF-8, save it as UTF-8 and push again')
  }
}
