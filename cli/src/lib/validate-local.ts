import {readdir, readFile} from 'node:fs/promises'
import {join, relative, sep} from 'node:path'
import {z} from 'zod'

import {configManager} from '../config/project-config.manager.js'
import {RESOURCE_BEHAVIORS} from '../resources/behaviors.js'
import {pinProblem} from '../types/plugin.js'
import {apiNamespaceProblem} from '../utils/api-namespace.js'
import {readLocalBlocks} from '../utils/block-format.js'
import {COMPOSER_JSON, wpackagistProblem} from '../utils/composer.js'
import {parseLocalOption} from '../utils/option-format.js'
import {readLocalPages} from '../utils/page-format.js'
import {configuredResourceDir, resolveRouteDir, RESOURCE_DIR_DEFAULTS} from '../utils/resource-dirs.js'
import {readLocalTemplates} from '../utils/template-format.js'
import {globalStylesFileProblem, THEME_STYLES_FILE_SUFFIX} from '../utils/theme-styles-format.js'
import {globToRegExp, matchesAny} from './exclude.js'
import {errorCode, errorMessage, isRecord} from './narrow.js'
import {checkJsonDir, fileProblem, JSON_OBJECT, type Problem} from './validate-files.js'

export type {Problem} from './validate-files.js'

export type ValidateResult = {
  checked: number
  problems: Problem[]
  valid: boolean
  // Worth a look but push-ready: an exclude glob matching no file.
  warnings: Problem[]
}

const DEFAULT_DIR = {
  acfDir: 'acf',
  blockDir: RESOURCE_DIR_DEFAULTS.block,
  cptDir: RESOURCE_DIR_DEFAULTS.cpt,
  formDir: 'forms',
  hookDir: RESOURCE_DIR_DEFAULTS.hook,
  menuDir: RESOURCE_DIR_DEFAULTS.menu,
  metaDir: RESOURCE_DIR_DEFAULTS.meta,
  optionDir: 'options',
  pageDir: 'pages',
  partDir: RESOURCE_DIR_DEFAULTS.part,
  patternDir: RESOURCE_DIR_DEFAULTS.pattern,
  roleDir: RESOURCE_DIR_DEFAULTS.role,
  snippetDir: RESOURCE_DIR_DEFAULTS.snippet,
  taxonomyDir: RESOURCE_DIR_DEFAULTS.taxonomy,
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
    const override = key === 'snippetDir' ? configuredResourceDir('snippet', localConfig) : localConfig[key]
    return join(cwd, rootDir, typeof override === 'string' ? override : DEFAULT_DIR[key])
  }

  checkLoopressJson(localConfig, problems)
  checked += 1

  checked += await checkComposerJson(cwd, problems)

  // Problems come out in the push order (RESOURCE_IDS), so keep the checks in that order.
  checked += await RESOURCE_BEHAVIORS.cpt.validate(resolve('cptDir'), problems)
  checked += await RESOURCE_BEHAVIORS.taxonomy.validate(resolve('taxonomyDir'), problems)
  checked += await RESOURCE_BEHAVIORS.meta.validate(resolve('metaDir'), problems)
  checked += await RESOURCE_BEHAVIORS.role.validate(resolve('roleDir'), problems)
  checked += await checkJsonDir(resolve('acfDir'), problems)
  checked += await RESOURCE_BEHAVIORS.route.validate(join(cwd, rootDir, resolveRouteDir(localConfig, rootDir, cwd)), problems)
  checked += await RESOURCE_BEHAVIORS.hook.validate(resolve('hookDir'), problems)

  const blocks = await readLocalBlocks(resolve('blockDir'))
  checked += blocks.blocks.length
  problems.push(...blocks.problems)

  checked += await checkJsonDir(resolve('formDir'), problems)
  checked += await RESOURCE_BEHAVIORS.pattern.validate(resolve('patternDir'), problems)

  const templates = await readLocalTemplates(resolve('templateDir'), resolve('partDir'))
  checked += templates.templates.length + templates.parts.length + templates.problems.length
  problems.push(...templates.problems)

  checked += await checkJsonDir(resolve('themeStyleDir'), problems, (raw, filePath) => {
    if (!filePath.endsWith(THEME_STYLES_FILE_SUFFIX)) return
    const problem = fileProblem(globalStylesFileProblem, raw)
    if (problem !== null) throw new Error(problem)
  })

  const pages = await readLocalPages(resolve('pageDir'))
  checked += pages.pages.length + pages.problems.length
  problems.push(...pages.problems)

  checked += await RESOURCE_BEHAVIORS.menu.validate(resolve('menuDir'), problems)

  // Same reader `option push` uses: a file missing "name", "autoload" or "value" is skipped
  // there with a warning, so it's a problem here.
  checked += await checkJsonDir(resolve('optionDir'), problems, parseLocalOption)
  checked += await RESOURCE_BEHAVIORS.snippet.validate(resolve('snippetDir'), problems)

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
