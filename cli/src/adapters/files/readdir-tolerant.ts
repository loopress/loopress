import type {Dirent} from 'node:fs'

import {readdir, stat} from 'node:fs/promises'
import {join, relative, resolve, sep} from 'node:path'

import {errorCode} from '../../utils/narrow.js'
import {withoutExcluded} from './exclude.js'

// A directory that was simply never pulled/pushed to yet (ENOENT) means "nothing there",
// not an error, unlike any other failure to read it (permissions, not-a-directory, ...).
export async function readdirTolerant(dir: string): Promise<string[]>
export async function readdirTolerant(dir: string, options: {recursive?: boolean; withFileTypes: true}): Promise<Dirent[]>
export async function readdirTolerant(
  dir: string,
  options?: {recursive?: boolean; withFileTypes?: boolean},
): Promise<Dirent[] | string[]> {
  try {
    // Excluded paths (adapters/files/exclude.ts) are hidden here, so every resource listing through this
    // helper leaves them out of a push or a diff on the environment that excludes them.
    return options?.withFileTypes
      ? withoutExcluded(dir, await readdir(dir, {recursive: options.recursive, withFileTypes: true}), (entry) => resolve(entry.parentPath, entry.name))
      : withoutExcluded(dir, await readdir(dir, {recursive: options?.recursive}), (entry) => entry)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return []

    throw error
  }
}

// Every file under `dir`, at any depth, as a path relative to `dir`. Always '/'-joined,
// never the OS separator: callers match these identities against server-sent filenames
// (which are always '/'-joined) or embed them in an API payload, so a Windows run must
// produce the exact same strings as a POSIX one. ENOENT on `dir` itself yields no files,
// same tolerance as readdirTolerant. A symlink to a file counts as that file (a project can
// link a route in from a shared checkout); a broken one, or one to a directory, is skipped.
export async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdirTolerant(dir, {recursive: true, withFileTypes: true})
  const paths = entries.map((entry) => join(entry.parentPath, entry.name))
  const kept = await Promise.all(entries.map((entry, index) => (entry.isSymbolicLink() ? isFile(paths[index] ?? '') : Promise.resolve(entry.isFile()))))
  return paths.filter((_, index) => kept[index]).map((path) => relative(dir, path).split(sep).join('/'))
}

function isFile(path: string): Promise<boolean> {
  return stat(path)
    .then((s) => s.isFile())
    .catch(() => false)
}
