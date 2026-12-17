import {Buffer} from 'node:buffer'
import {mkdir, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'

import {errorCode} from './narrow.js'

// Undefined when the file does not exist.
export async function readOptional(path: string): Promise<Uint8Array | undefined> {
  try {
    return await readFile(path)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

// Every file under `path`, itself when it is a file, none when it does not exist.
async function filesUnder(path: string): Promise<string[]> {
  try {
    if (!(await stat(path)).isDirectory()) return [path]
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return []
    throw error
  }

  // A symlink to a file counts as that file (the pulls read and write through it), its content
  // is saved and put back through it.
  const entries = await readdir(path, {recursive: true, withFileTypes: true})
  const candidates = entries.filter((entry) => entry.isFile() || entry.isSymbolicLink()).map((entry) => ({file: join(entry.parentPath, entry.name), link: entry.isSymbolicLink()}))
  const linkedFiles = await Promise.all(candidates.map(async ({file, link}) => !link || (await stat(file).then((target) => target.isFile()).catch(() => false))))
  return candidates.filter((_, index) => linkedFiles[index]).map(({file}) => file)
}

// Every file under `paths`, without reading any.
export async function listFiles(paths: string[]): Promise<string[]> {
  return (await Promise.all(paths.map(async (path) => filesUnder(resolve(path))))).flat()
}

// The content of every file under `paths` (each a file or a directory, read recursively),
// keyed by absolute path.
export async function readTree(paths: string[]): Promise<Map<string, Uint8Array>> {
  const files = (await Promise.all(paths.map(async (path) => filesUnder(resolve(path))))).flat()
  return new Map(await Promise.all(files.map(async (file) => [file, await readFile(file)] as const)))
}

export function sameContent(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  return a === undefined || b === undefined ? a === b : Buffer.compare(a, b) === 0
}

// Puts the files under `paths` back as `readTree` saw them: a file written since is restored, a
// file created since is removed, a file removed since is written again.
export async function restoreTree(paths: string[], saved: Map<string, Uint8Array>): Promise<void> {
  const current = await readTree(paths)
  await Promise.all(
    current.keys().filter((path) => !saved.has(path)).map(async (path) => rm(path, {force: true})),
  )
  await Promise.all(
    [...saved]
      .filter(([path, content]) => !sameContent(current.get(path), content))
      .map(async ([path, content]) => {
        await mkdir(dirname(path), {recursive: true})
        await writeFile(path, content)
      }),
  )
}
