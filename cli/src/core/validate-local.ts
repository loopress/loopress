import {readdir, readFile} from 'node:fs/promises'
import {join, relative, sep} from 'node:path'
import {z} from 'zod'

import type {Problem} from '../adapters/files/validate-files.js'
import type {ResourceBehavior} from '../resources/behavior.js'

import {globToRegExp, matchesAny} from '../adapters/files/exclude.js'
import {configuredResourceDir, isResourceDirKind, resolveRouteDir, RESOURCE_DIR_DEFAULTS, type ResourceDirKind} from '../adapters/files/resource-dirs.js'
import {configManager} from '../config/project-config.manager.js'
import {apiNamespaceProblem} from '../resources/api-namespace.js'
import {RESOURCE_BEHAVIORS} from '../resources/behaviors.js'
import {RESOURCES} from '../resources/index.js'
import {errorCode, isRecord} from '../utils/narrow.js'

export type {Problem} from '../adapters/files/validate-files.js'

export type ValidateResult = {
  checked: number
  problems: Problem[]
  valid: boolean
  // Worth a look but push-ready: an exclude glob matching no file, a key loopress.json doesn't
  // have, a hook that registers nothing.
  warnings: Problem[]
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
  const dirOf = (kind: ResourceDirKind): string =>
    join(cwd, rootDir, kind === 'route' ? resolveRouteDir(localConfig, rootDir, cwd) : (configuredResourceDir(kind, localConfig) ?? RESOURCE_DIR_DEFAULTS[kind]))

  checkLoopressJson(localConfig, problems)
  const warnings = await unknownKeys(localConfig)
  checked += 1

  // Problems come out in the push order (RESOURCE_IDS), so one resource at a time.
  /* eslint-disable no-await-in-loop -- the order of the problems is the push order */
  for (const resource of RESOURCES) {
    const behavior: ResourceBehavior = RESOURCE_BEHAVIORS[resource.id]
    if (behavior.validateConfig) checked += await behavior.validateConfig(localConfig, problems, cwd)
    if (behavior.validate && isResourceDirKind(resource.id)) checked += await behavior.validate(dirOf(resource.id), problems, dirOf, warnings)
  }
  /* eslint-enable no-await-in-loop */

  warnings.push(...(await checkExcludes(localConfig, join(cwd, rootDir), problems)))

  return {checked, problems, valid: problems.length === 0, warnings}
}

const CONFIG_SCHEMA = z.object({properties: z.record(z.string(), z.unknown())})

// A key the CLI never reads, likely a typo (`hooksDir` for `hookDir`): every command ignores it
// without a word, so its setting has no effect. A warning: the rest of the file still works.
async function unknownKeys(localConfig: Record<string, unknown>): Promise<Problem[]> {
  const keys = Object.keys(localConfig)
  if (keys.length === 0) return []
  const schema = await readFile(new URL('../../schemas/project-config.schema.json', import.meta.url), 'utf8')
  const known = Object.keys(CONFIG_SCHEMA.parse(JSON.parse(schema)).properties)
  return keys
    .filter((key) => !known.includes(key))
    .map((key) => ({file: 'loopress.json', message: `unknown key "${key}", ignored. Known keys: ${known.filter((name) => name !== '$schema').join(', ')}`}))
}

// `environments.<name>.exclude` (adapters/files/exclude.ts): a list of globs per environment. A glob that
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


// `api` is the old name of `route`: same checks, same single setting.
function checkNamespaceConfig(name: 'api' | 'route', value: unknown, problems: Problem[]): void {
  if (value === undefined) return
  if (!isRecord(value) || Array.isArray(value)) {
    problems.push({file: 'loopress.json', message: `"${name}" must be an object like {"namespace": "loopress-api/v1"}`})
    return
  }

  const unknown = Object.keys(value).filter((key) => key !== 'namespace')
  if (unknown.length > 0) {
    problems.push({file: 'loopress.json', message: `"${name}" has unknown ${unknown.length === 1 ? 'key' : 'keys'}: ${unknown.join(', ')} (only "namespace" is supported)`})
  }

  if (value.namespace === undefined) return
  const message = apiNamespaceProblem(value.namespace, `${name}.namespace`)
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

  checkNamespaceConfig('route', localConfig.route, problems)
  checkNamespaceConfig('api', localConfig.api, problems)

}

// Mirrors adapters/files/loopress-config.ts:readLocalConfig, but rooted at an explicit directory rather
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
