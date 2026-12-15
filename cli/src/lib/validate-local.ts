import {readdir, readFile} from 'node:fs/promises'
import {basename, join, relative, sep} from 'node:path'
import pMap from 'p-map'
import {z} from 'zod'

import {configManager} from '../config/project-config.manager.js'
import {pinProblem} from '../types/plugin.js'
import {apiNamespaceProblem} from '../utils/api-namespace.js'
import {readLocalBlocks} from '../utils/block-format.js'
import {COMPOSER_JSON, wpackagistProblem} from '../utils/composer.js'
import {CPT_SPEC, declaredFileChecker, META_SPEC, PATTERN_SPEC, ROLE_SPEC, TAXONOMY_SPEC} from '../utils/declared-type-format.js'
import {menuFileProblem} from '../utils/menu-format.js'
import {parseLocalOption} from '../utils/option-format.js'
import {readLocalHtmlFiles, readLocalPages} from '../utils/page-format.js'
<<<<<<< Updated upstream
import {configuredResourceDir, resolveRouteDir, RESOURCE_DIR_DEFAULTS} from '../utils/resource-dirs.js'
=======
import {resolveRouteDir, RESOURCE_DIR_DEFAULTS} from '../utils/resource-dirs.js'
>>>>>>> Stashed changes
import {parseType} from '../utils/snippet-format.js'
import {readLocalTemplates} from '../utils/template-format.js'
import {globalStylesFileProblem, THEME_STYLES_FILE_SUFFIX} from '../utils/theme-styles-format.js'
import {globToRegExp, matchesAny} from './exclude.js'
import {loadSnippets} from './load-snippets.js'
import {errorCode, errorMessage, isRecord} from './narrow.js'
import {API_FILES_RESOURCE, HOOK_FILES_RESOURCE, phpFileProblems, type PhpFilesResource} from './php-files-command.js'
import {readdirTolerant} from './readdir-tolerant.js'

export type Problem = {file: string; message: string}

export type ValidateResult = {
  checked: number
  problems: Problem[]
  valid: boolean
  // Worth a look but push-ready: an exclude glob matching no file.
  warnings: Problem[]
}

// Directories holding one JSON document per resource. Snippets (code file plus JSON sidecar)
// and api routes (`.php`, not JSON) are checked separately, options too (a stricter shape).
const JSON_RESOURCE_DIRS = ['acfDir', 'formDir'] as const

const DEFAULT_DIR = {
  acfDir: 'acf',
  blockDir: RESOURCE_DIR_DEFAULTS.block,
  cptDir: 'cpt',
  formDir: 'forms',
  hookDir: 'hooks',
  menuDir: 'menus',
  metaDir: 'meta',
  optionDir: 'options',
  pageDir: 'pages',
  partDir: RESOURCE_DIR_DEFAULTS.part,
  patternDir: RESOURCE_DIR_DEFAULTS.pattern,
  roleDir: RESOURCE_DIR_DEFAULTS.role,
  snippetDir: 'snippets',
  taxonomyDir: 'taxonomies',
  templateDir: RESOURCE_DIR_DEFAULTS.template,
  themeStyleDir: 'theme',
}

// Inspects the local tracked files under `cwd` without contacting WordPress: JSON files parse
// and have the right shape, snippet sidecars use a known type, `loopress.json` points at a
// real project, `composer.json` is well formed. Never throws for a bad file, it collects the
// problem and moves on.
export async function validateLocal(cwd: string): Promise<ValidateResult> {
  const problems: Problem[] = []
  let checked = 0

  const localConfig = await readConfig(cwd, problems)
  const rootDir = typeof localConfig.rootDir === 'string' ? localConfig.rootDir : '.'
  const resolve = (key: keyof typeof DEFAULT_DIR): string => {
    const override = key === 'snippetDir' ? configuredResourceDir('snippets', localConfig) : localConfig[key]
    return join(cwd, rootDir, typeof override === 'string' ? override : DEFAULT_DIR[key])
  }

  checkLoopressJson(localConfig, problems)
  checked += 1

  checked += await checkComposerJson(cwd, problems)

  // In order, so the problems come out in directory order.
  const counts = await pMap(JSON_RESOURCE_DIRS, (key) => checkJsonDir(resolve(key), problems), {concurrency: 1})
  checked += counts.reduce((sum, count) => sum + count, 0)

  // `menu-locations.json` sits in the menus directory and is not a menu.
  checked += await checkJsonDir(resolve('menuDir'), problems, (raw, filePath) => {
    if (basename(filePath) === 'menu-locations.json') return
    const problem = fileProblem(menuFileProblem, raw)
    if (problem !== null) throw new Error(problem)
  })
  checked += await checkJsonDir(resolve('themeStyleDir'), problems, (raw, filePath) => {
    if (!filePath.endsWith(THEME_STYLES_FILE_SUFFIX)) return
    const problem = fileProblem(globalStylesFileProblem, raw)
    if (problem !== null) throw new Error(problem)
  })

  // Same reader `option push` uses: a file missing "name", "autoload" or "value" is skipped
  // there with a warning, so it's a problem here.
  checked += await checkJsonDir(resolve('optionDir'), problems, parseLocalOption)
  checked += await checkJsonDir(resolve('cptDir'), problems, declaredFileChecker(CPT_SPEC))
  checked += await checkJsonDir(resolve('taxonomyDir'), problems, declaredFileChecker(TAXONOMY_SPEC))
  checked += await checkJsonDir(resolve('metaDir'), problems, declaredFileChecker(META_SPEC))
  checked += await checkJsonDir(resolve('roleDir'), problems, declaredFileChecker(ROLE_SPEC))
  checked += await checkPatterns(resolve('patternDir'), problems)

<<<<<<< Updated upstream
  checked += await checkSnippets(resolve('snippetDir'), problems)
=======
  checked += await checkSnippets(resolve('snippetsDir'), problems)
>>>>>>> Stashed changes
  checked += await checkPhpDir(join(cwd, rootDir, resolveRouteDir(localConfig, rootDir, cwd)), problems, 'REST route file is empty', API_FILES_RESOURCE)
  checked += await checkPhpDir(resolve('hookDir'), problems, 'Hook file is empty', HOOK_FILES_RESOURCE)

  const blocks = await readLocalBlocks(resolve('blockDir'))
  checked += blocks.blocks.length
  problems.push(...blocks.problems)

  const pages = await readLocalPages(resolve('pageDir'))
  checked += pages.pages.length + pages.problems.length
  problems.push(...pages.problems)

  const templates = await readLocalTemplates(resolve('templateDir'), resolve('partDir'))
  checked += templates.templates.length + templates.parts.length + templates.problems.length
  problems.push(...templates.problems)

  const warnings = await checkExcludes(localConfig, join(cwd, rootDir), problems)

  return {checked, problems, valid: problems.length === 0, warnings}
}

// `environments.<name>.exclude` (lib/exclude.ts): a list of globs per environment. A glob that
// matches no file is a warning, not a problem: likely a typo or a renamed file, so the feature it
// was meant to hold back would reach that environment.
async function checkExcludes(localConfig: Record<string, unknown>, root: string, problems: Problem[]): Promise<Problem[]> {
  const {environments} = localConfig
  if (environments === undefined) return []
  if (!isRecord(environments) || Array.isArray(environments)) {
    problems.push({file: 'loopress.json', message: '"environments" must be an object of environment name -> settings'})
    return []
  }

  const excludes: Array<{name: string; pattern: string}> = []
  for (const [name, settings] of Object.entries(environments)) {
    const parsed = ENVIRONMENT_SETTINGS.safeParse(settings)
    if (parsed.success) {
      for (const pattern of parsed.data.exclude ?? []) excludes.push({name, pattern})
    } else {
      problems.push({file: 'loopress.json', message: `environments.${name} must be an object with an optional "exclude" list of glob strings`})
    }
  }

  // The project is only walked when some environment excludes something.
  if (excludes.length === 0) return []
  const files = await projectFiles(root)
  return excludes
    .filter(({pattern}) => {
      const matcher = globToRegExp(pattern)
      return files.every((segments) => !matchesAny([matcher], segments))
    })
    .map(({name, pattern}) => ({file: 'loopress.json', message: `environments.${name}.exclude: "${pattern}" matches no file`}))
}

const ENVIRONMENT_SETTINGS = z.strictObject({exclude: z.array(z.string()).optional()})

// Every file under `root` as '/'-split segments, without node_modules and .git.
async function projectFiles(root: string): Promise<string[][]> {
  const files: string[][] = []
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, {withFileTypes: true})
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return
      throw error
    }

    const subdirs: string[] = []
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (!entry.isDirectory()) files.push(relative(root, path).split(sep))
      else if (entry.name !== 'node_modules' && entry.name !== '.git') subdirs.push(path)
    }

    await Promise.all(subdirs.map((subdir) => walk(subdir)))
  }

  await walk(root)
  return files
}

// Same directory rules as pages (flat, .html only), then the same checks as `pattern push`.
async function checkPatterns(dir: string, problems: Problem[]): Promise<number> {
  const check = declaredFileChecker(PATTERN_SPEC)
  const {files, problems: found} = await readLocalHtmlFiles(dir, (slug, raw) => {
    check(raw, join(dir, `${slug}.html`))
  }, {
    message: `the file name must be 1 to ${PATTERN_SPEC.slugMaxLength} lowercase letters, digits, "_" or "-"`,
    pattern: new RegExp(`^[a-z0-9_-]{1,${PATTERN_SPEC.slugMaxLength}}$`, 'u'),
  })
  problems.push(...found)
  return files.length + found.length
}

// Recursive: both api/ and hooks/ files can live in a nested path-segment directory
// (invoice-pdf/[order_id].php, content/filters.php), a non-recursive scan would silently
// never check those.
async function checkPhpDir(dir: string, problems: Problem[], emptyMessage: string, spec: PhpFilesResource): Promise<number> {
  const entries = await readdirTolerant(dir, {recursive: true, withFileTypes: true})
  // parentPath is the entry's actual containing directory, which only equals `dir` itself
  // for a top-level file: recursive readdir() nests entry.name to the basename alone, so
  // join(dir, entry.name) would silently point at the wrong (top-level) path for anything
  // one level deep or more.
  const filePaths = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.php')).map((entry) => join(entry.parentPath, entry.name))
  const files = await Promise.all(filePaths.map(async (filePath) => ({content: await readFile(filePath, 'utf8'), filePath})))

  for (const {content, filePath} of files) {
    if (content.trim() === '') {
      problems.push({file: filePath, message: emptyMessage})
      continue
    }

    // The same checks push runs, so a file that passes here doesn't fail there.
    const filename = relative(dir, filePath).replaceAll(sep, '/').replace(/\.php$/u, '')
    for (const message of phpFileProblems(spec, filename, content)) problems.push({file: filePath, message})
  }

  return files.length
}

const JSON_OBJECT = z.record(z.string(), z.unknown())

async function checkComposerJson(cwd: string, problems: Problem[]): Promise<number> {
  let raw: string
  try {
    raw = await readFile(join(cwd, 'composer.json'), 'utf8')
  } catch {
    // No composer.json is fine, Composer sync is optional.
    return 0
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    problems.push({file: 'composer.json', message: `not valid JSON: ${errorMessage(error)}`})
    return 1
  }

  const result = COMPOSER_JSON.safeParse(parsed)
  if (result.success) {
    const problem = wpackagistProblem(result.data)
    if (problem) problems.push({file: 'composer.json', message: problem})
  } else {
    for (const {message} of result.error.issues) problems.push({file: 'composer.json', message})
  }

  return 1
}

// Recursive: ACF keeps one subdirectory per object type (acf/field-groups/*.json); a
// top-level-only scan silently never checked those. `shape` runs on files that are JSON objects and
// throws to report a resource-specific problem.
async function checkJsonDir(dir: string, problems: Problem[], shape?: (raw: string, filePath: string) => unknown): Promise<number> {
  const entries = await readdirTolerant(dir, {recursive: true, withFileTypes: true})
  // parentPath, not dir: see checkPhpDir.
  const filePaths = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json')).map((entry) => join(entry.parentPath, entry.name))
  const files = await Promise.all(filePaths.map(async (filePath) => ({filePath, raw: await readFile(filePath, 'utf8')})))

  for (const {filePath, raw} of files) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      problems.push({file: filePath, message: `not valid JSON: ${errorMessage(error)}`})
      continue
    }

    if (!JSON_OBJECT.safeParse(parsed).success) {
      problems.push({file: filePath, message: 'expected a JSON object'})
      continue
    }

    try {
      shape?.(raw, filePath)
    } catch (error) {
      problems.push({file: filePath, message: errorMessage(error)})
    }
  }

  return files.length
}

// `checkJsonDir` already ruled out a file that is not a JSON object.
function fileProblem(check: (data: Record<string, unknown>) => null | string, raw: string): null | string {
  const data: unknown = JSON.parse(raw)
  return isRecord(data) ? check(data) : null
}

function checkApiConfig(api: unknown, problems: Problem[]): void {
  if (api === undefined) return
  if (!isRecord(api) || Array.isArray(api)) {
    problems.push({file: 'loopress.json', message: '"api" must be an object like {"namespace": "loopress-api/v1"}'})
    return
  }

  const unknown = Object.keys(api).filter((key) => key !== 'namespace')
  if (unknown.length > 0) {
    problems.push({file: 'loopress.json', message: `"api" has unknown ${unknown.length === 1 ? 'key' : 'keys'}: ${unknown.join(', ')} (only "namespace" is supported)`})
  }

  if (api.namespace === undefined) return
  const message = apiNamespaceProblem(api.namespace)
  if (message) problems.push({file: 'loopress.json', message})
}

function checkLoopressJson(localConfig: Record<string, unknown>, problems: Problem[]): void {
  const {projectId} = localConfig
  if (typeof projectId === 'string') {
    const project = configManager.getProject(projectId)
    if (!project) {
      problems.push({
        file: 'loopress.json',
        message: `projectId "${projectId}" is not a configured project (run \`lps project config\`)`,
      })
    } else if (Object.keys(project.environments).length === 0) {
      problems.push({file: 'loopress.json', message: `project "${project.name}" has no environments configured`})
    }
  }

  checkApiConfig(localConfig.api, problems)

  const {plugins} = localConfig as {plugins?: unknown}
  if (plugins === undefined) return

  const manifest = JSON_OBJECT.safeParse(plugins)
  if (!manifest.success) {
    problems.push({file: 'loopress.json', message: '"plugins" must be an object of slug -> version string or {version, active}'})
    return
  }

  for (const [slug, version] of Object.entries(manifest.data)) {
    // The object form is what `plugin pull` writes for a plugin installed but inactive (see PluginPin).
    const message = pinProblem(slug, version)
    if (message) problems.push({file: 'loopress.json', message})
  }
}

async function checkSnippets(dir: string, problems: Problem[]): Promise<number> {
  const listing = await readdirTolerant(dir)
  if (listing.length === 0) return 0

  // loadSnippets reports unreadable files and unparseable sidecars through onSkip.
  let snippets
  try {
    snippets = await loadSnippets(dir, (message) => {
      problems.push({file: dir, message})
    })
  } catch (error) {
    problems.push({file: dir, message: errorMessage(error)})
    return 0
  }

  // loadSnippets coerces an invalid `type` to the extension default rather than failing, so
  // check the raw sidecars for a bogus enum value the schema would reject.
  const sidecars = listing.filter((file) => file.endsWith('.json'))
  // An unreadable sidecar reads as '', reported as not valid JSON like a broken one.
  const raws = await Promise.all(
    sidecars.map(async (file) => {
      const filePath = join(dir, file)
      return {filePath, raw: await readFile(filePath, 'utf8').catch(() => '')}
    }),
  )
  for (const {filePath, raw} of raws) {
    let meta: unknown
    try {
      meta = JSON.parse(raw)
    } catch {
      problems.push({file: filePath, message: 'not valid JSON'})
      continue
    }

    if (!isRecord(meta)) {
      problems.push({file: filePath, message: 'expected a JSON object'})
      continue
    }

    if (meta.type !== undefined && parseType(meta.type) === null) {
      problems.push({file: filePath, message: `"type": ${JSON.stringify(meta.type)} is not one of css, html, js, php, text`})
    }

    if (meta.id !== undefined && !Number.isSafeInteger(meta.id)) {
      problems.push({file: filePath, message: '"id" must be an integer'})
    }
  }

  return snippets.length + sidecars.length
}

// Mirrors utils/loopress-config.ts:readLocalConfig, but rooted at an explicit directory rather
// than process.cwd() so the whole check is driveable from a test without process.chdir(), which
// vitest's worker threads forbid. A missing file just means "no config".
async function readConfig(cwd: string, problems: Problem[]): Promise<Record<string, unknown>> {
  let raw: string
  try {
    raw = await readFile(join(cwd, 'loopress.json'), 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {}
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    problems.push({file: 'loopress.json', message: 'loopress.json is not valid JSON. Fix or delete it, then run `lps init` again.'})
    return {}
  }

  if (isRecord(parsed) && !Array.isArray(parsed)) return parsed
  problems.push({file: 'loopress.json', message: 'expected a JSON object'})
  return {}
}
