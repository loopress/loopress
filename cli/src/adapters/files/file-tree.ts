import {readdir, readFile, stat} from 'node:fs/promises'
import {isAbsolute, join, relative, resolve, sep} from 'node:path'

import {errorCode} from '../../utils/narrow.js'

// The path of `name` under `dir`. A name can come from the site (an ACF key, a hook, an app asset): one
// that leaves `dir` is refused, or a compromised site could read or write any file of this machine.
export function fileInside(dir: string, name: string): string {
  const inside = relative(resolve(dir), resolve(join(dir, name)))
  if (inside === '' || inside.split(sep)[0] === '..' || isAbsolute(inside)) {
    throw new Error(`Refusing the file name "${name}": it is outside ${dir}. Check the site, it may be compromised.`)
  }

  return join(dir, name)
}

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
