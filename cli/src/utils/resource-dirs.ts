import {existsSync, readdirSync} from 'node:fs'
import {join, resolve} from 'node:path'

import {type LoopressLocalConfig} from './loopress-config.js'

// The default subdirectory for each file-backed resource, relative to rootDir. Used whenever
// loopress.json has no `<kind>Dir` key, which is the case for a fresh `lps init`.
export const RESOURCE_DIR_DEFAULTS = {
  acf: 'acf',
  apps: 'apps',
  block: 'blocks',
  blockCss: 'theme/blocks',
  cpt: 'cpt',
  css: 'theme/css',
  form: 'forms',
  hooks: 'hooks',
  menu: 'menus',
  meta: 'meta',
  options: 'options',
  page: 'pages',
  part: 'theme/parts',
  pattern: 'patterns',
  role: 'roles',
  route: 'routes',
  snippets: 'snippets',
  taxonomy: 'taxonomies',
  template: 'theme/templates',
  themeStyles: 'theme',
} as const

export type ResourceDirKind = keyof typeof RESOURCE_DIR_DEFAULTS

function isResourceDirKind(key: string): key is ResourceDirKind {
  return Object.hasOwn(RESOURCE_DIR_DEFAULTS, key)
}

// Object.keys() is typed string[] even on an `as const` object: narrowed back to its own keys.
export const RESOURCE_DIR_KINDS: ResourceDirKind[] = Object.keys(RESOURCE_DIR_DEFAULTS).filter((key) => isResourceDirKind(key))

const CONFIG_KEY: Record<ResourceDirKind, keyof LoopressLocalConfig> = {
  acf: 'acfDir',
  apps: 'appDir',
  block: 'blockDir',
  blockCss: 'blockCssDir',
  cpt: 'cptDir',
  css: 'cssDir',
  form: 'formDir',
  hooks: 'hookDir',
  menu: 'menuDir',
  meta: 'metaDir',
  options: 'optionDir',
  page: 'pageDir',
  part: 'partDir',
  pattern: 'patternDir',
  role: 'roleDir',
  route: 'routeDir',
<<<<<<< Updated upstream
  snippets: 'snippetDir',
=======
  snippets: 'snippetsDir',
>>>>>>> Stashed changes
  taxonomy: 'taxonomyDir',
  template: 'templateDir',
  themeStyles: 'themeStyleDir',
}

const warned = new Set<string>()

function warnOnce(message: string): void {
  if (warned.has(message)) return
  warned.add(message)
  process.stderr.write(`Warning: ${message}\n`)
}

// REST routes used to live under `apiDir` / `api/`. Both are still read when the new `routeDir` /
// `routes/` is absent, with a warning. To remove at 1.0.
export function resolveRouteDir(localConfig: LoopressLocalConfig, rootDir: string, base = '.'): string {
  if (typeof localConfig.routeDir === 'string') return localConfig.routeDir
  if (typeof localConfig.apiDir === 'string') {
    warnOnce('"apiDir" in loopress.json is now "routeDir", rename it. "apiDir" is still read for now.')
    return localConfig.apiDir
  }

  if (!existsSync(resolve(base, rootDir, RESOURCE_DIR_DEFAULTS.route)) && existsSync(resolve(base, rootDir, 'api'))) {
    warnOnce('the default REST route directory is now "routes/", rename "api/". "api/" is still read for now.')
    return 'api'
  }

  return RESOURCE_DIR_DEFAULTS.route
}

<<<<<<< Updated upstream
// The directory loopress.json sets for a resource, if any. `snippetsDir` was renamed `snippetDir`:
// it is still read when the new key is absent, with a warning. To remove at 1.0.
export function configuredResourceDir(kind: ResourceDirKind, localConfig: LoopressLocalConfig): string | undefined {
  const configured = localConfig[CONFIG_KEY[kind]]
  if (typeof configured === 'string') return configured
  if (kind === 'snippets' && typeof localConfig.snippetsDir === 'string') {
    warnOnce('"snippetsDir" in loopress.json is now "snippetDir", rename it. "snippetsDir" is still read for now.')
    return localConfig.snippetsDir
  }

  return undefined
}

=======
>>>>>>> Stashed changes
// Resolves where a resource's files live: an explicit override wins, otherwise the
// loopress.json `<kind>Dir` setting, otherwise the built-in default, all under `rootDir`.
// Shared by every pull/push command (via LoopressCommand's resolve*Path helpers) and by
// `lps diff`, so the resolution rule has a single home.
export function resolveResourceDir(kind: ResourceDirKind, localConfig: LoopressLocalConfig, override?: string): string {
  if (override) return override

  const rootDir = localConfig.rootDir ?? '.'
  if (kind === 'route') return join(rootDir, resolveRouteDir(localConfig, rootDir))

<<<<<<< Updated upstream
  return join(rootDir, configuredResourceDir(kind, localConfig) ?? RESOURCE_DIR_DEFAULTS[kind])
=======
  const configured = localConfig[CONFIG_KEY[kind]]
  return join(rootDir, typeof configured === 'string' ? configured : RESOURCE_DIR_DEFAULTS[kind])
>>>>>>> Stashed changes
}

// Whether the project uses a resource at all: its directory exists and holds something (an empty
// directory is what `git` cannot even keep, and what a tool leaves behind). What the aggregate `lps push`,
// `lps pull` and `lps diff` go by for a resource backed by a plugin the site may not have.
export function projectUses(kind: ResourceDirKind, localConfig: LoopressLocalConfig): boolean {
  const dir = resolve(resolveResourceDir(kind, localConfig))
  try {
    return existsSync(dir) && readdirSync(dir).length > 0
  } catch {
    return false
  }
}

// The project has files for the Loopress child theme to hold: templates, parts or CSS. Without
// them the child would be empty, activateChildTheme or not: `lps theme activate` covers that.
export function projectHasChildThemeFiles(localConfig: LoopressLocalConfig): boolean {
  return (['template', 'part', 'css', 'blockCss'] as const).some((kind) => projectUses(kind, localConfig))
}
