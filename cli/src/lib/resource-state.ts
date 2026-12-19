import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {ResourceState} from './diff-state.js'
import type {ResourceStateProvider} from './resource-state-provider.js'

import {RESOURCE_BEHAVIORS} from '../resources/behaviors.js'
import {isWpackagist} from '../utils/composer.js'
import {formatPageProblems, readLocalHtmlFiles} from '../utils/html-files.js'
import {CHILD_THEME_ENDPOINT, type ChildTheme, parsePartFile, parseTemplateFile, type Part, type Template, TEMPLATE_SLUG_RULE} from '../utils/template-format.js'
import {errorCode, isRecord} from './narrow.js'
import {isApplicative404, type WpClient} from './wp-client.js'

export {omit} from './json-state.js'
export {type ResourceStateProvider} from './resource-state-provider.js'

// ---- Templates and parts ---------------------------------------------------------------

// Both live in the Loopress child theme (ChildThemeController), one GET answers for both. A
// template or part edited in the Site Editor gets `siteEditor: 'customized'` on the remote side
// only, so it always shows as drift: its database copy is what the site renders, not the file.
function childThemeFiles(child: ChildTheme, kind: 'parts' | 'templates'): ResourceState {
  const files: Array<Part | Template> = child[kind]
  const state: ResourceState = new Map(files.map(({slug, ...rest}) => [slug, rest]))
  for (const entry of child.customized) {
    const [dir, slug] = entry.split('/', 2)
    if (dir === kind && slug !== undefined) {
      const existing = state.get(slug)
      state.set(slug, {...(isRecord(existing) && existing), siteEditor: 'customized'})
    }
  }

  return state
}

async function childThemeState(wp: WpClient, kind: 'parts' | 'templates'): Promise<ResourceState> {
  return childThemeFiles(await wp.get<ChildTheme>(CHILD_THEME_ENDPOINT), kind)
}

// The whole child theme, as `lps theme child push` writes it in one mirroring PUT: ids are
// `templates/<slug>`, `parts/<slug>` and `css/<file>` (`css/style.css`, `css/blocks/core/button.css`).
// The site only reports each CSS file's sha256, so that is the compared value: the CSS itself is
// kept in the push's snapshot payload (commands/theme/child/push.ts). Not in
// RESOURCE_STATE_PROVIDERS: `lps diff` already compares templates and parts on their own, and
// nothing reads the CSS back from the local files to compare with.
export function childThemeSnapshotState(child: ChildTheme): ResourceState {
  const state: ResourceState = new Map()
  for (const kind of ['templates', 'parts'] as const) {
    for (const [slug, value] of childThemeFiles(child, kind)) state.set(`${kind}/${slug}`, value)
  }

  for (const [file, hash] of Object.entries(child.css ?? {})) state.set(`css/${file}`, hash)
  // The child of the active theme: another parent activated since the push shows as drift, and
  // the rollback refuses to write one theme's snapshot into another's child.
  state.set('stylesheet', child.stylesheet)
  return state
}

export const childThemeProvider: ResourceStateProvider = {
  dirKind: 'template',
  local: () => Promise.reject(new Error('The child theme is only compared on the site, see `lps diff --only template --only part`.')),
  remote: async (wp) => childThemeSnapshotState(await wp.get<ChildTheme>(CHILD_THEME_ENDPOINT)),
  resource: 'theme-template',
  title: 'Child theme (templates, parts and CSS)',
}

const templateProvider: ResourceStateProvider = {
  dirKind: 'template',
  fileExtension: '.html',
  async local(dir) {
    const {files, problems} = await readLocalHtmlFiles(dir, parseTemplateFile, TEMPLATE_SLUG_RULE)
    if (problems.length > 0) throw new Error(formatPageProblems(problems))
    return new Map(files.map(({slug, ...rest}) => [slug, rest]))
  },
  remote: async (wp) => childThemeState(wp, 'templates'),
  resource: 'template',
  title: 'Templates',
}

const partProvider: ResourceStateProvider = {
  dirKind: 'part',
  fileExtension: '.html',
  async local(dir) {
    const {files, problems} = await readLocalHtmlFiles(dir, parsePartFile, TEMPLATE_SLUG_RULE)
    if (problems.length > 0) throw new Error(formatPageProblems(problems))
    return new Map(files.map(({slug, ...rest}) => [slug, rest]))
  },
  remote: async (wp) => childThemeState(wp, 'parts'),
  resource: 'part',
  title: 'Template parts',
}

export const RESOURCE_STATE_PROVIDERS: ResourceStateProvider[] = [
  RESOURCE_BEHAVIORS.snippet.state,
  RESOURCE_BEHAVIORS.form.state,
  RESOURCE_BEHAVIORS.acf.state,
  RESOURCE_BEHAVIORS.route.state,
  RESOURCE_BEHAVIORS.hook.state,
  RESOURCE_BEHAVIORS.block.state,
  templateProvider,
  partProvider,
  RESOURCE_BEHAVIORS.page.state,
  RESOURCE_BEHAVIORS.menu.state,
  RESOURCE_BEHAVIORS.cpt.state,
  RESOURCE_BEHAVIORS.taxonomy.state,
  RESOURCE_BEHAVIORS.meta.state,
  RESOURCE_BEHAVIORS.role.state,
  RESOURCE_BEHAVIORS.pattern.state,
  RESOURCE_BEHAVIORS.option.state,
  RESOURCE_BEHAVIORS['theme-style'].state,
]

export function getResourceStateProvider(resource: string): ResourceStateProvider {
  const provider = RESOURCE_STATE_PROVIDERS.find((candidate) => candidate.resource === resource)
  if (!provider) throw new Error(`No resource-state provider for "${resource}"`)
  return provider
}

// ---- Composer ---------------------------------------------------------------------------

// Composer isn't a directory of items but two files at the project root, so it sits outside
// RESOURCE_STATE_PROVIDERS. The compared value is each file's text.
const COMPOSER_JSON_ENDPOINT = 'loopress/v1/composer/json'
const COMPOSER_LOCK_ENDPOINT = 'loopress/v1/composer/lock'

// Environment metadata, not packages: each server realigns `config.platform.php` on its own
// PHP_VERSION and writes its Composer version and the resolution time into the lock. They
// differ between two sites with the same packages, so they never count as drift.
type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function without(object: JsonObject, ...keys: string[]): JsonObject {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)))
}

function normalizeJson(text: string, strip: (data: JsonObject) => JsonObject): string {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return text
  }

  return isObject(data) ? `${JSON.stringify(strip(data), null, 4)}\n` : text
}

// The WordPress.org plugins and themes a plugin push writes into the site's composer.json, which
// `lps composer pull` leaves out of the local file (loopress.json owns them, see withoutWpackagist).
function stripWpackagist(section: unknown): unknown {
  return isObject(section) ? Object.fromEntries(Object.entries(section).filter(([name]) => !isWpackagist(name))) : section
}

function withoutWpackagistEntries(data: JsonObject): JsonObject {
  return {
    ...data,
    ...(data.require !== undefined && {require: stripWpackagist(data.require)}),
    ...(data['require-dev'] !== undefined && {'require-dev': stripWpackagist(data['require-dev'])}),
  }
}

// The site adds an empty `"require-dev": {}` to a composer.json that had none: absent and empty are the same.
function withoutEmptyRequireDev(data: JsonObject): JsonObject {
  const dev = data['require-dev']
  const empty = Array.isArray(dev) ? dev.length === 0 : isObject(dev) && Object.keys(dev).length === 0
  return empty ? without(data, 'require-dev') : data
}

export function normalizeComposerJson(text: string): string {
  return normalizeJson(text, (raw) => {
    const data = withoutEmptyRequireDev(withoutWpackagistEntries(raw))
    const {config} = data
    if (!isObject(config)) return data
    const {platform} = config
    const platformRest = isObject(platform) ? without(platform, 'php') : platform
    const nextConfig =
      isObject(platformRest) && Object.keys(platformRest).length === 0
        ? without(config, 'platform')
        : {...config, ...(platform !== undefined && {platform: platformRest})}
    return Object.keys(nextConfig).length === 0 ? without(data, 'config') : {...data, config: nextConfig}
  })
}

function stripPublishedTime(list: unknown): unknown {
  return Array.isArray(list) ? list.map((pkg: unknown) => (isObject(pkg) ? without(pkg, 'published-time', 'time') : pkg)) : list
}

export function normalizeComposerLock(text: string): string {
  return normalizeJson(text, (data) => ({
    ...without(data, 'platform-overrides', 'plugin-api-version', 'content-hash'),
    ...(data.packages !== undefined && {packages: stripPublishedTime(data.packages)}),
    ...(data['packages-dev'] !== undefined && {'packages-dev': stripPublishedTime(data['packages-dev'])}),
  }))
}

// The state to compare: the raw one (kept as is for rollback snapshots) minus that metadata.
export function normalizeComposerState(state: ResourceState): ResourceState {
  const normalized: ResourceState = new Map()
  for (const [file, text] of state) {
    if (typeof text === 'string') {normalized.set(file, file === 'composer.json' ? normalizeComposerJson(text) : normalizeComposerLock(text))}
    else {normalized.set(file, text)}
  }

  return normalized
}

export async function composerRemoteState(wp: WpClient): Promise<ResourceState> {
  const state: ResourceState = new Map()

  const {composerJson} = await wp.get<{composerJson: string}>(COMPOSER_JSON_ENDPOINT)
  state.set('composer.json', composerJson)

  try {
    const {composerLock} = await wp.get<{composerLock: string}>(COMPOSER_LOCK_ENDPOINT)
    state.set('composer.lock', composerLock)
  } catch (error) {
    // A site that never pushed Composer dependencies has no lock yet, the same tolerated 404
    // as `composer pull`.
    if (!isApplicative404(error, 'composer.lock not found')) throw error
  }

  return state
}

export async function composerLocalState(rootDir: string): Promise<ResourceState> {
  const files = await Promise.all(
    ['composer.json', 'composer.lock'].map(async (file) => {
      try {
        return [file, await readFile(join(rootDir, file), 'utf8')] as const
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error
        return null
      }
    }),
  )

  return new Map(files.filter((file) => file !== null))
}
