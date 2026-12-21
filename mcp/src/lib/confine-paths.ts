import {readdir, readFile, realpath} from 'node:fs/promises'
import {basename, dirname, isAbsolute, relative, resolve, sep} from 'node:path'

// realpath of the deepest existing ancestor, plus what does not exist yet.
async function realResolve(path: string): Promise<string> {
  let existing = resolve(path)
  const tail: string[] = []
  for (;;) {
    try {
      return resolve(await realpath(existing), ...tail)
    } catch {
      const parent = dirname(existing)
      if (parent === existing) return resolve(path)
      tail.unshift(basename(existing))
      existing = parent
    }
  }
}

const VALUE_FLAGS = new Set(['--env', '--type', '--plugin'])

async function configuredDirectories(cwd: string): Promise<string[]> {
  let config: Record<string, unknown>
  try {
    config = JSON.parse(await readFile(resolve(cwd, 'loopress.json'), 'utf8')) as Record<string, unknown>
  } catch {
    config = {}
  }

  const rootDir = typeof config.rootDir === 'string' ? config.rootDir : '.'
  const root = resolve(cwd, rootDir)
  const dirs = [root]
  // Default destinations (`<rootDir>/acf`, `<rootDir>/theme`, ...) are not in the config: any
  // symlink directly under the root is checked too.
  try {
    for (const entry of await readdir(root, {withFileTypes: true})) {
      if (entry.isSymbolicLink()) dirs.push(resolve(root, entry.name))
    }
  } catch {
    // no root directory yet: nothing to follow
  }

  for (const [key, value] of Object.entries(config)) {
    if (key.endsWith('Dir') && key !== 'rootDir' && typeof value === 'string') dirs.push(resolve(root, value))
  }

  return dirs
}

/**
 * The private copy only holds the working directory, so anything resolving outside it (symlinks
 * followed) would be read live at apply time. Returns the offending path, or undefined.
 */
export async function findPathOutside(cwd: string, args: string[]): Promise<string | undefined> {
  // Any non-flag argument may be a path (a bare name can be a symlink); one that stays inside is harmless.
  const base = await realpath(cwd)
  // `option rm <name>` takes an option name (`/custom` is valid), not a path.
  const values = args[0] === 'option' && args[1] === 'rm' ? args.filter((_, index) => index !== 2) : args
  // The value of a flag (`--env staging`, `--type group`) is not a path.
  const operands = values.filter((arg, index) => !arg.startsWith('-') && !(index > 0 && VALUE_FLAGS.has(values[index - 1])))
  const candidates = [...operands.map((arg) => resolve(cwd, arg)), ...(await configuredDirectories(cwd))]
  for (const candidate of candidates) {
    const rel = relative(base, await realResolve(candidate))
    if (rel.split(sep)[0] === '..' || isAbsolute(rel)) return candidate
  }

  return undefined
}

export function outsideMessage(path: string): string {
  return (
    `Refusing to change anything from "${path}": it is outside the working directory, so it cannot be frozen for the dry run ` +
    'and could differ when the change is applied. Run this change with `lps`, where you confirm it.'
  )
}
