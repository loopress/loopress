import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {ResourceState} from '../../core/diff-state.js'

import {isApplicative404, type WpClient} from '../../adapters/wordpress/wp-client.js'
import {errorCode} from '../../utils/narrow.js'
import {isWpackagist} from './composer.js'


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
