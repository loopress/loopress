import {readdir, readFile, readlink, realpath} from 'node:fs/promises'
import {basename, dirname, isAbsolute, relative, resolve, sep} from 'node:path'

// realpath of the deepest existing ancestor, plus what does not exist yet. A dangling symlink is
// followed too: writing to it creates its target.
async function realResolve(path: string, hops = 0): Promise<string> {
  let existing = resolve(path)
  const tail: string[] = []
  for (;;) {
    try {
      return resolve(await realpath(existing), ...tail)
    } catch {
      const target = await readlink(existing).catch(() => undefined)
      // 40 is the usual system limit: past it (a loop) nothing can be written there either.
      if (target !== undefined && hops < 40) return realResolve(resolve(dirname(existing), target, ...tail), hops + 1)
      const parent = dirname(existing)
      if (parent === existing) return resolve(path)
      tail.unshift(basename(existing))
      existing = parent
    }
  }
}

// Where the CLI reads and writes each resource when loopress.json does not set its key, relative to
// `rootDir`. A copy of the CLI's defaults (it exports no module for them): a test keeps them equal.
export const DEFAULT_DIRECTORIES: Record<string, string> = {
  acfDir: 'acf',
  appDir: 'apps',
  blockCssDir: 'theme/blocks',
  blockDir: 'blocks',
  cptDir: 'cpt',
  cssDir: 'theme/css',
  formDir: 'forms',
  hookDir: 'hooks',
  menuDir: 'menus',
  metaDir: 'meta',
  optionDir: 'options',
  pageDir: 'pages',
  partDir: 'theme/parts',
  patternDir: 'patterns',
  roleDir: 'roles',
  routeDir: 'routes',
  snippetDir: 'snippets',
  taxonomyDir: 'taxonomies',
  templateDir: 'theme/templates',
  themeStyleDir: 'theme',
}

// `api` is the former name of `routes`, still used by the CLI. The others are written next to the resources.
const OTHER_DESTINATIONS = ['api', '.loopress', 'composer.json', 'composer.lock']

async function projectPaths(cwd: string): Promise<{destinations: string[]; root: string}> {
  let config: Record<string, unknown> = {}
  try {
    config = (JSON.parse(await readFile(resolve(cwd, 'loopress.json'), 'utf8')) as Record<string, unknown> | null) ?? {}
  } catch {
    // no readable loopress.json: the defaults apply
  }

  const root = resolve(cwd, typeof config.rootDir === 'string' ? config.rootDir : '.')
  const configured = Object.entries(config).filter(([key, value]) => key.endsWith('Dir') && key !== 'rootDir' && typeof value === 'string')
  const directories = Object.values({...DEFAULT_DIRECTORIES, ...Object.fromEntries(configured)}) as string[]
  return {
    destinations: [resolve(cwd, 'loopress.json'), ...[...directories, ...OTHER_DESTINATIONS].map((path) => resolve(root, path))],
    root,
  }
}

// The arguments that are paths: the one right after the verb (`acf pull <path>`) and the value of
// `--path`. Command words, names (`option rm /custom`) and other flag values (`--env staging`) are not.
function pathArguments(args: string[]): string[] {
  const verb = args.findIndex((arg) => ['pull', 'push', 'rollback'].includes(arg))
  const indexes = [verb === -1 ? -1 : verb + 1, args.indexOf('--path') + 1 || -1]
  return args.filter((arg, index) => indexes.includes(index) && !arg.startsWith('-'))
}

// Every symlink below a directory (`acf/<type>`, a single file...), dependencies left out.
async function symlinksUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, {withFileTypes: true}).catch(() => [])
  const links = entries.filter((entry) => entry.isSymbolicLink()).map((entry) => resolve(dir, entry.name))
  const directories = entries.filter((entry) => entry.isDirectory() && !['.git', 'node_modules'].includes(entry.name))
  const nested = await Promise.all(directories.map((entry) => symlinksUnder(resolve(dir, entry.name))))
  return [...links, ...nested.flat()]
}

/**
 * The first path of a command that resolves outside the working directory (symlinks followed), or
 * undefined: its path arguments, `rootDir`, and every place the CLI keeps a resource in, configured
 * or default. `nested` also looks for symlinks inside them, for a pull, which writes through them
 * (the private copy a push runs from has no symlink).
 */
export async function findPathOutside(cwd: string, args: string[], {nested = false} = {}): Promise<string | undefined> {
  const base = await realpath(cwd)
  const {destinations, root} = await projectPaths(cwd)
  const targets = [...pathArguments(args).map((arg) => resolve(cwd, arg)), ...destinations]

  const firstOutside = async (candidates: string[]) => {
    for (const candidate of candidates) {
      const rel = relative(base, await realResolve(candidate))
      if (rel.split(sep)[0] === '..' || isAbsolute(rel)) return candidate
    }

    return undefined
  }

  // The targets first: nothing outside the working directory is ever walked.
  const outside = await firstOutside([root, ...targets])
  if (outside || !nested) return outside
  return firstOutside((await Promise.all([...new Set(targets)].map((target) => symlinksUnder(target)))).flat())
}

export function outsideMessage(path: string): string {
  return (
    `Refusing to change anything from "${path}": it is outside the working directory, so it cannot be frozen for the dry run ` +
    'and could differ when the change is applied. Run this change with `lps`, where you confirm it.'
  )
}
