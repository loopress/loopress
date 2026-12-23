import {readdir, readFile, readlink, realpath} from 'node:fs/promises'
import {dirname, isAbsolute, join, parse, relative, resolve, sep} from 'node:path'

const components = (path: string): string[] => path.split(sep === '\\' ? /[/\\]/ : '/')

// Where a write to `path` (absolute) lands, resolved one component at a time like the system does: a
// symlink is followed before the `..` after it, and a dangling one too, since writing to it creates
// its target. What does not exist yet is kept as is.
async function realResolve(path: string): Promise<string> {
  let current = parse(path).root
  const pending = components(path.slice(current.length))
  let hops = 0
  for (let part = pending.shift(); part !== undefined; part = pending.shift()) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      current = dirname(current)
      continue
    }

    const next = join(current, part)
    try {
      current = await realpath(next)
    } catch {
      const target = await readlink(next).catch(() => undefined)
      // 40 is the usual system limit: past it (a loop) nothing can be written there either.
      if (target === undefined || hops >= 40) {
        current = next
        continue
      }

      hops++
      const {root} = parse(target)
      if (root !== '') current = resolve(current, root)
      pending.unshift(...components(target.slice(root.length)))
    }
  }

  return current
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

// Former names of two keys, still read by the CLI when the new one is not set.
const FORMER_KEYS: Record<string, string> = {routeDir: 'apiDir', snippetDir: 'snippetsDir'}

// Written next to the resources.
const OTHER_DESTINATIONS = ['.loopress', 'composer.json', 'composer.lock']

// What a pull writes besides `.loopress/`, for the topics that are not one resource in one directory.
const PULL_DESTINATIONS: Record<string, {config?: boolean; directories?: string[]; files?: string[]}> = {
  composer: {files: ['composer.json', 'composer.lock']},
  plugin: {config: true},
  // The site's namespace goes to loopress.json.
  route: {config: true, directories: ['routeDir']},
  theme: {config: true, directories: ['themeStyleDir']},
  'theme style': {directories: ['themeStyleDir']},
  'theme version': {config: true},
}

function directoriesOf(config: Record<string, unknown>, key: string): string[] {
  const configured = [config[key], config[FORMER_KEYS[key]]].find((value) => typeof value === 'string')
  if (configured !== undefined) return [configured]
  // `api` is the former name of `routes`, still used by the CLI.
  return key === 'routeDir' ? [DEFAULT_DIRECTORIES[key], 'api'] : [DEFAULT_DIRECTORIES[key]]
}

// `rootDir`, and the places the command keeps files in. A pull of one resource only has its own (none
// when a path argument replaces it). Everything else, and a topic not known here, gets them all.
async function projectPaths(cwd: string, args: string[]): Promise<{destinations: string[]; root: string}> {
  let config: Record<string, unknown> = {}
  try {
    config = (JSON.parse(await readFile(resolve(cwd, 'loopress.json'), 'utf8')) as Record<string, unknown> | null) ?? {}
  } catch {
    // no readable loopress.json: the defaults apply
  }

  const root = resolve(cwd, typeof config.rootDir === 'string' ? config.rootDir : '.')
  // An absolute directory is joined to `rootDir` by the CLI: both readings are checked.
  const under = (paths: string[]) => [...new Set(paths.flatMap((path) => [resolve(root, path), join(root, path)]))]
  const configFile = resolve(cwd, 'loopress.json')

  const verb = args.indexOf('pull')
  const topic = args.slice(0, Math.max(verb, 0)).join(' ')
  const ownKey = `${topic}Dir`
  const own = Object.hasOwn(PULL_DESTINATIONS, topic)
    ? PULL_DESTINATIONS[topic]
    : Object.hasOwn(DEFAULT_DIRECTORIES, ownKey) && {directories: [ownKey]}
  if (own) {
    const directories = pathArguments(args).length > 0 ? [] : (own.directories ?? []).flatMap((key) => directoriesOf(config, key))
    return {destinations: [...(own.config ? [configFile] : []), ...under([...directories, ...(own.files ?? []), '.loopress'])], root}
  }

  const directories = Object.keys(DEFAULT_DIRECTORIES).flatMap((key) => directoriesOf(config, key))
  return {destinations: [configFile, ...under([...directories, ...OTHER_DESTINATIONS])], root}
}

// The arguments that are paths: the one right after the verb (`acf pull <path>`) and the value of
// `--path`. Command words, names (`option rm /custom`) and other flag values (`--env staging`) are not.
function pathArguments(args: string[]): string[] {
  const verb = args.findIndex((arg) => ['pull', 'push', 'rollback'].includes(arg))
  const indexes = [verb === -1 ? -1 : verb + 1, args.indexOf('--path') + 1 || -1]
  return args.filter((arg, index) => indexes.includes(index) && !arg.startsWith('-'))
}

// The first symlink below a directory that `isOutside`, dependencies left out. A symlink to a directory
// that stays inside is walked too: the CLI writes through it. `seen` holds the real directories already
// walked, so a cycle ends.
async function symlinkOutside(dir: string, isOutside: (path: string) => Promise<boolean>, seen: Set<string>): Promise<string | undefined> {
  const real = await realpath(dir).catch(() => undefined)
  if (real === undefined || seen.has(real)) return undefined
  seen.add(real)
  for (const entry of await readdir(real, {withFileTypes: true}).catch(() => [])) {
    if (['.git', 'node_modules'].includes(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink() && (await isOutside(path))) return path
    const nested = entry.isSymbolicLink() || entry.isDirectory() ? await symlinkOutside(path, isOutside, seen) : undefined
    if (nested !== undefined) return nested
  }

  return undefined
}

/**
 * The first path of a command that resolves outside the working directory (symlinks followed), or
 * undefined: its path arguments, `rootDir`, and the places the CLI keeps its files in, configured or
 * default (only its own for the pull of one resource). `nested` also looks for symlinks inside them,
 * for a pull, which writes through them (the private copy a push runs from has no symlink).
 */
export async function findPathOutside(cwd: string, args: string[], {nested = false} = {}): Promise<string | undefined> {
  const base = await realpath(cwd)
  const {destinations, root} = await projectPaths(cwd, args)
  const targets = [...pathArguments(args).map((arg) => resolve(cwd, arg)), ...destinations]
  const isOutside = async (path: string) => {
    const rel = relative(base, await realResolve(path))
    return rel.split(sep)[0] === '..' || isAbsolute(rel)
  }

  // The targets first: nothing outside the working directory is ever walked.
  for (const target of [root, ...targets]) if (await isOutside(target)) return target
  if (!nested) return undefined
  const seen = new Set<string>()
  for (const target of targets) {
    const outside = await symlinkOutside(target, isOutside, seen)
    if (outside !== undefined) return outside
  }

  return undefined
}

export function outsideMessage(path: string): string {
  return (
    `Refusing to change anything from "${path}": it is outside the working directory, so it cannot be frozen for the dry run ` +
    'and could differ when the change is applied. Run this change with `lps`, where you confirm it.'
  )
}
