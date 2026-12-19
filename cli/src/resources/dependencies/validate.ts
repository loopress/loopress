import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {type ConfigValidator, JSON_OBJECT,type Problem} from '../../adapters/files/validate-files.js'
import {pinProblem} from '../../types/plugin.js'
import {errorMessage} from '../../utils/narrow.js'
import {COMPOSER_JSON, wpackagistProblem} from './composer.js'

// loopress.json's `plugins`: each slug pinned to a version string or {version, active}. Counted
// with loopress.json itself, so it checks no file of its own.
export const validatePlugins: ConfigValidator = (localConfig, problems) => {
  checkPlugins(localConfig, problems)
  return Promise.resolve(0)
}

function checkPlugins(localConfig: Record<string, unknown>, problems: Problem[]): void {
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

// composer.json, when the project has one: well formed, no WordPress.org package (loopress.json owns them).
export const validateComposer: ConfigValidator = async (_localConfig, problems, cwd) => checkComposerJson(cwd, problems)
