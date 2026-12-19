import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {z} from 'zod'

import type {SyncIntent} from './sync.js'

import {errorMessage} from '../../utils/narrow.js'
import {isExactVersion} from '../../utils/version.js'

// Only the sections the CLI reads are checked: the rest is Composer's own business, and goes
// back to disk untouched.
export const COMPOSER_JSON = z.looseObject(
  {
    require: z.record(z.string(), z.string('"require" must map each package to a version constraint'), '"require" must be an object').optional(),
    'require-dev': z
      .record(z.string(), z.string('"require-dev" must map each package to a version constraint'), '"require-dev" must be an object')
      .optional(),
  },
  'expected a JSON object',
)

export type ComposerJson = z.infer<typeof COMPOSER_JSON>

// Returns the parsed object itself, not zod's copy: zod's output moves the checked keys first, and
// withoutWpackagist writes this object back to composer.json.
export function parseComposerJson(raw: string): ComposerJson {
  const parsed: unknown = JSON.parse(raw)
  if (isComposerJson(parsed)) return parsed
  const issues = COMPOSER_JSON.safeParse(parsed).error?.issues ?? []
  throw new Error(`Invalid composer.json: ${issues.map(({message}) => message).join(', ')}`)
}

function isComposerJson(value: unknown): value is ComposerJson {
  return COMPOSER_JSON.safeParse(value).success
}

export async function readComposerJson(): Promise<ComposerJson | null> {
  const path = join(process.cwd(), 'composer.json')
  if (!existsSync(path)) return null
  try {
    const content = await readFile(path, 'utf8')
    return parseComposerJson(content)
  } catch {
    return null
  }
}

export async function readComposerLock(): Promise<null | string> {
  const path = join(process.cwd(), 'composer.lock')
  if (!existsSync(path)) return null
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

// Rewrites a JSON file the way it was indented (Composer itself writes 4 spaces), so a pull only
// shows the entries it changed in the git diff. A file with no indentation to copy gets 4 spaces.
function stringifyLike(original: string, value: unknown): string {
  const indent = /^([ \t]+)"/mu.exec(original)?.[1] ?? ' '.repeat(4)
  return JSON.stringify(value, null, indent) + (original.endsWith('\n') ? '\n' : '')
}

// What a push installs: `require`, plus `require-dev` on the local environment only (Query
// Monitor, or a premium plugin's free edition to develop against). A remote site never gets
// `require-dev`, the same split as `composer install --no-dev` on a production server. The two
// stay apart so the site's composer.json keeps `require-dev` where it was (a pull gives it back).
export function requireToInstall(composerJson: ComposerJson, includeDev: boolean): {dev: Record<string, string>; require: Record<string, string>} {
  return {dev: includeDev ? {...composerJson['require-dev']} : {}, require: {...composerJson.require}}
}

// The libraries a push sends: `librariesDev` only when the environment installs `require-dev`,
// so a remote site's own `require-dev` is never touched. `libraries` still carries `require-dev`
// too: a plugin from before `librariesDev` ignores it and installs everything under `require`,
// as it always did, rather than removing what moved to `require-dev`.
export function composerIntent(composerJson: ComposerJson, includeDev: boolean): SyncIntent {
  const {dev, require} = requireToInstall(composerJson, includeDev)
  return {...librariesIntent({...require, ...dev}), ...(includeDev && {librariesDev: dev})}
}

function sitePackages(siteComposerJson: string): undefined | {dev: string[]; require: string[]} {
  try {
    const site = parseComposerJson(siteComposerJson)
    const libraries = (map: Record<string, string> | undefined) =>
      Object.keys(map ?? {}).filter((name) => name !== 'composer/installers' && !isWpackagist(name))
    return {dev: libraries(site['require-dev']), require: libraries(site.require)}
  } catch {
    return undefined
  }
}

// The PHP libraries the site has that this push removes: the ones in the site's composer.json
// that the local file no longer declares. A library moved between `require` and `require-dev`
// is not removed. Empty when the site's file cannot be read.
export function droppedLibraries(siteComposerJson: string, composerJson: ComposerJson, includeDev: boolean): string[] {
  const site = sitePackages(siteComposerJson)
  if (!site) return []
  const {dev, require} = requireToInstall(composerJson, includeDev)
  const kept = new Set([...Object.keys(require), ...Object.keys(dev)])
  // A remote push leaves the site's `require-dev` alone.
  const candidates = includeDev ? [...site.require, ...site.dev] : site.require
  return [...new Set(candidates)].filter((name) => !kept.has(name)).toSorted((a, b) => a.localeCompare(b))
}

// How many libraries the site has, for the refusal of a composer.json with no `require`.
export function siteLibraryCount(siteComposerJson: string, includeDev = false): number {
  const site = sitePackages(siteComposerJson)
  if (!site) return 0
  return includeDev ? site.require.length + site.dev.length : site.require.length
}

// A snapshot restored by `lps composer rollback` mirrors the whole file the site had: all three
// intent namespaces. `composer/installers` is owned by the server scaffold, never sent.
export function toIntent(require: Record<string, string>): SyncIntent {
  const plugins: Record<string, string> = {}
  const themes: Record<string, string> = {}
  const libraries: Record<string, string> = {}

  for (const [name, constraint] of Object.entries(require)) {
    if (name === 'composer/installers') continue
    if (name.startsWith('wpackagist-plugin/')) {
      plugins[name.slice('wpackagist-plugin/'.length)] = constraint
    } else if (name.startsWith('wpackagist-theme/')) {
      themes[name.slice('wpackagist-theme/'.length)] = constraint
    } else {
      libraries[name] = constraint
    }
  }

  return {libraries, plugins, themes}
}

// composer.json holds the PHP libraries only: `composer/installers` is owned by the server
// scaffold, never sent. The plugins and themes sections of the intent are left out on purpose,
// the server then leaves what it has for them as it is (loopress.json owns them).
export function librariesIntent(require: Record<string, string>): SyncIntent {
  return {libraries: Object.fromEntries(Object.entries(require).filter(([name]) => name !== 'composer/installers'))}
}

const WPACKAGIST = /^wpackagist-(plugin|theme)\/(.+)$/u

export function isWpackagist(name: string): boolean {
  return name.startsWith('wpackagist-plugin/') || name.startsWith('wpackagist-theme/')
}

// The loopress.json pin for a Composer constraint: an exact version is kept, anything else
// (`^9.4`, `*`) becomes "latest", the only floating pin loopress.json knows.
function pinBlock(kind: 'plugins' | 'themes', version: string): string {
  const quoted = JSON.stringify(version)
  return kind === 'plugins' ? '{"version": ' + quoted + ', "active": true}' : quoted
}

function pinFor(constraint: string): string {
  return isExactVersion(constraint) ? constraint : 'latest'
}

// A `wpackagist-*` entry in composer.json is an error: plugins and themes are declared in
// loopress.json. The message carries the exact block to paste there, nothing is left to guess.
// Returns undefined when composer.json is clean.
export function wpackagistProblem(composerJson: ComposerJson): string | undefined {
  const entries = Object.entries({...composerJson.require, ...composerJson['require-dev']}).flatMap(([name, constraint]) => {
    const match = WPACKAGIST.exec(name)
    return match ? [{constraint, kind: match[1] === 'plugin' ? 'plugins' : 'themes', slug: match[2] ?? ''}] : []
  })
  if (entries.length === 0) return undefined

  const blocks = (['plugins', 'themes'] as const).flatMap((kind) => {
    const ofKind = entries.filter((entry) => entry.kind === kind)
    if (ofKind.length === 0) return []
    // A theme pin is a version only: the lockfile never switches the active theme.
    const lines = ofKind.map(({constraint, slug}) => `    ${JSON.stringify(slug)}: ${pinBlock(kind, pinFor(constraint))}`)
    return [`  ${JSON.stringify(kind)}: {\n${lines.join(',\n')}\n  }`]
  })

  const declared = entries.map(({kind, slug}) => `wpackagist-${kind === 'plugins' ? 'plugin' : 'theme'}/${slug}`).join(', ')
  return (
    `composer.json declares WordPress.org plugins or themes (${declared}). ` +
    'Those belong in loopress.json, composer.json is for PHP libraries only. Remove them from composer.json and add this to loopress.json:\n' +
    blocks.join(',\n')
  )
}

// Throws when composer.json (if there is one) declares a plugin or theme. Used by every push.
export async function assertNoWpackagist(path: string): Promise<void> {
  if (!existsSync(path)) return
  let composerJson: ComposerJson
  try {
    composerJson = parseComposerJson(await readFile(path, 'utf8'))
  } catch (error) {
    throw new Error(error instanceof SyntaxError ? `Invalid composer.json: ${error.message}` : errorMessage(error), {cause: error})
  }

  const problem = wpackagistProblem(composerJson)
  if (problem) throw new Error(problem)
}

// What `lps composer pull` writes: the server's composer.json minus the WordPress.org plugins
// and themes, which loopress.json owns. Returned untouched when there is nothing to remove.
export function withoutWpackagist(raw: string): string {
  const composerJson = parseComposerJson(raw)
  const strip = (section: Record<string, string> | undefined) =>
    section && Object.fromEntries(Object.entries(section).filter(([name]) => !isWpackagist(name)))
  const require = strip(composerJson.require)
  const requireDev = strip(composerJson['require-dev'])
  const unchanged =
    Object.keys(require ?? {}).length === Object.keys(composerJson.require ?? {}).length &&
    Object.keys(requireDev ?? {}).length === Object.keys(composerJson['require-dev'] ?? {}).length
  if (unchanged) return raw

  const result: Record<string, unknown> = {...composerJson}
  if (require) result.require = require
  if (requireDev) result['require-dev'] = requireDev
  return stringifyLike(raw, result)
}
