import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {extname, join} from 'node:path'

import {walkFiles} from '../../adapters/files/readdir-tolerant.js'

// Shared contract between `lps app push`/`pull` and the WordPress plugin's AppsController.
// A "manifest" is the whole description of one committed build; the plugin stores it verbatim
// in the `loopress_apps` option and the shortcode renders from it.

export type AppFile = {
  path: string
  sha256: string
  size: number
}

export type AppEntry = {
  scripts: string[]
  styles: string[]
}

// Cross-Origin-Resource-Policy the server sends with the app's files. Mirrors the server's
// AppManifest::SUPPORTED_CROSS_ORIGIN; `cross-origin` is the browser default, i.e. the field unset.
export const CROSS_ORIGIN_POLICIES = ['same-origin', 'same-site'] as const
export type CrossOriginPolicy = (typeof CROSS_ORIGIN_POLICIES)[number]

// loopress.app.json, one per app directory. Everything is optional: sensible defaults are
// derived from the directory name and dist/index.html.
export type AppConfigFile = {
  assetsDir?: string
  crossOrigin?: CrossOriginPolicy
  entry?: AppEntry
  mountSelector?: string
  name?: string
  // Only "hash" is supported today; a stored file could still carry something else, so it is
  // typed loosely here and validated in parseAppConfig.
  routing?: string
}

export type AppManifest = {
  buildId: string
  crossOrigin?: CrossOriginPolicy
  entry: AppEntry
  files: AppFile[]
  mountSelector: string
  name: string
  routing: 'hash'
}

// The committed manifest as the site returns it: `crossOrigin` is null when unset.
// `crossOriginApplied` and `intact` come from the site: the policy was written, and every stored
// file still has its hash on disk. An older plugin sends neither: the files are unverified, so
// that push commits again (the commit checks the hashes) instead of reporting a no-op.
export type RemoteAppManifest = Omit<Partial<AppManifest>, 'crossOrigin'> & {
  crossOrigin?: null | string
  crossOriginApplied?: boolean
  intact?: boolean
}

export const APP_CONFIG_FILENAME = 'loopress.app.json'
const DEFAULT_ASSETS_DIR = 'dist'

// Static assets a bundler emits, mirrors the server's AppsDirectory::ALLOWED_EXTENSIONS.
// `.php` and friends are absent on purpose: these files are served straight off wp-content/.
const ALLOWED_EXTENSIONS = new Set([
  '.avif', '.bmp', '.cjs', '.css', '.csv', '.eot', '.gif', '.htm', '.html', '.ico', '.jpeg',
  '.jpg', '.js', '.json', '.map', '.mjs', '.mp3', '.mp4', '.ogg', '.otf',
  '.pdf', '.png', '.svg', '.ttf', '.txt',
  '.wasm', '.webm', '.webmanifest', '.webp', '.woff', '.woff2', '.xml',
])

export function isAllowedAsset(relPath: string): boolean {
  return ALLOWED_EXTENSIONS.has(extname(relPath).toLowerCase())
}

// Builds the sorted file list of a dist directory. Throws on a file whose extension the
// server would reject, so the push fails locally with a clear message instead of a 400
// halfway through the upload.
export async function buildFileList(distDir: string): Promise<AppFile[]> {
  const relPaths = (await walkFiles(distDir)).toSorted((a, b) => a.localeCompare(b))

  const refused = relPaths.find((path) => !isAllowedAsset(path))
  if (refused !== undefined) {
    throw new Error(
      `${refused}: extension ${extname(refused) || '(none)'} is not an allowed static asset. Remove it from the build output or the bundle.`,
    )
  }

  return Promise.all(
    relPaths.map(async (path): Promise<AppFile> => {
      const buf = await readFile(join(distDir, path))
      return {path, sha256: createHash('sha256').update(buf).digest('hex'), size: buf.length}
    }),
  )
}

// A stable content hash of the whole build: changes if and only if some file's bytes change.
// Used as the enqueue `?ver` (cache busting) and as the build identity in `app list`.
export function computeBuildId(files: AppFile[]): string {
  const digest = createHash('sha256')
  for (const file of files.toSorted((a, b) => a.path.localeCompare(b.path))) {
    digest.update(`${file.path}:${file.sha256}\n`)
  }

  return digest.digest('hex').slice(0, 12)
}

function normalizeAssetUrl(url: string): string {
  let path = url.trim()
  const schemeMatch = /^(?:[a-z]+:)?\/\/[^/]+(\/.*)$/iu.exec(path)?.[1]
  if (schemeMatch) path = schemeMatch
  path = path.replace(/^\.?\//u, '')

  return path
}

// Reads the <script type="module"> and <link rel="stylesheet"> the build's own index.html
// declares. This is what a bundler already writes; Loopress does not guess or reorder.
export function deriveEntry(indexHtml: string): AppEntry {
  const scripts: string[] = []
  for (const tag of indexHtml.match(/<script\b[^>]*>/giu) ?? []) {
    if (!/\btype=["']module["']/iu.test(tag)) continue
    const src = /\bsrc=["']([^"']+)["']/iu.exec(tag)?.[1]
    if (src) scripts.push(normalizeAssetUrl(src))
  }

  const styles: string[] = []
  for (const tag of indexHtml.match(/<link\b[^>]*>/giu) ?? []) {
    if (!/\brel=["']stylesheet["']/iu.test(tag)) continue
    const href = /\bhref=["']([^"']+)["']/iu.exec(tag)?.[1]
    if (href) styles.push(normalizeAssetUrl(href))
  }

  return {scripts, styles}
}

// Files new on this build or whose hash moved. Deletions are handled server-side on commit
// (with a one-generation grace for in-flight sessions), never by this diff.
export function diffFiles(local: AppFile[], remote: AppFile[]): AppFile[] {
  const remoteByPath = new Map(remote.map((file) => [file.path, file.sha256]))

  return local.filter((file) => remoteByPath.get(file.path) !== file.sha256)
}

// The site's committed build is already this one: same files, same entry and settings. Its
// commit would write nothing new but would demote that build to "previous" and delete the
// grace files of the one before it, so the push skips it.
export function isCommitted(local: AppManifest, remote: RemoteAppManifest | undefined): boolean {
  if (!remote?.files || remote.intact !== true) return false
  if (local.crossOrigin !== undefined && remote.crossOriginApplied !== true) return false
  return (
    remote.buildId === local.buildId &&
    remote.routing === local.routing &&
    remote.mountSelector === local.mountSelector &&
    (remote.crossOrigin ?? undefined) === local.crossOrigin &&
    JSON.stringify(remote.entry?.scripts) === JSON.stringify(local.entry.scripts) &&
    JSON.stringify(remote.entry?.styles) === JSON.stringify(local.entry.styles) &&
    remote.files.length === local.files.length &&
    diffFiles(local.files, remote.files).length === 0
  )
}

export function parseAppConfig(raw: string, appDir: string): AppConfigFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${join(appDir, APP_CONFIG_FILENAME)} is not valid JSON`)
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`${join(appDir, APP_CONFIG_FILENAME)} must be a JSON object`)
  }

  const config = parsed as AppConfigFile
  // APP_NAME_PATTERN would coerce 123 to "123", a name another folder may declare as a string.
  if (typeof (config.name ?? '') !== 'string') {
    throw new TypeError(`${join(appDir, APP_CONFIG_FILENAME)}: name must be a string`)
  }

  if (config.routing !== undefined && config.routing !== 'hash') {
    throw new Error(
      `${join(appDir, APP_CONFIG_FILENAME)}: routing "${config.routing}" is not supported, only "hash" works without a server rewrite`,
    )
  }

  if (config.crossOrigin !== undefined && !CROSS_ORIGIN_POLICIES.includes(config.crossOrigin)) {
    const supported = CROSS_ORIGIN_POLICIES.map((policy) => JSON.stringify(policy)).join(' or ')
    throw new Error(
      `${join(appDir, APP_CONFIG_FILENAME)}: crossOrigin "${config.crossOrigin}" is not supported, use ${supported}`,
    )
  }

  return config
}

export const APP_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u

export function invalidAppNameMessage(name: string): string {
  return `Invalid app name "${name}": lowercase letters, digits and hyphens only, no leading or trailing hyphen`
}

// Assembles the full manifest for one app directory: reads loopress.app.json, hashes the
// dist directory, derives the entry from index.html (or takes it from the config), computes
// the build id.
export async function loadAppManifest(
  appDir: string,
  dirName: string,
): Promise<{configPath: string; distDir: string; manifest: AppManifest}> {
  const configPath = join(appDir, APP_CONFIG_FILENAME)
  const config = parseAppConfig(await readFile(configPath, 'utf8'), appDir)

  const name = config.name ?? dirName
  if (!APP_NAME_PATTERN.test(name)) {
    throw new Error(invalidAppNameMessage(name))
  }

  const distDir = join(appDir, config.assetsDir ?? DEFAULT_ASSETS_DIR)
  const files = await buildFileList(distDir)
  if (files.length === 0) {
    throw new Error(`No files in ${distDir}. Build the app first, then run \`lps app push\`.`)
  }

  const filePaths = new Set(files.map((file) => file.path))

  let entry: AppEntry
  if (config.entry) {
    entry = config.entry
  } else if (filePaths.has('index.html')) {
    entry = deriveEntry(await readFile(join(distDir, 'index.html'), 'utf8'))
  } else {
    throw new Error(
      `${distDir} has no index.html to read the entry from. Add an "entry" object to ${APP_CONFIG_FILENAME}.`,
    )
  }

  const missing = [...entry.scripts, ...entry.styles].filter((ref) => !filePaths.has(ref))
  if (missing.length > 0) {
    throw new Error(`Entry references files not in the build output: ${missing.join(', ')}`)
  }

  if (entry.scripts.length === 0) {
    throw new Error(`No <script type="module"> entry found for app "${name}".`)
  }

  return {
    configPath,
    distDir,
    manifest: {
      buildId: computeBuildId(files),
      ...(config.crossOrigin && {crossOrigin: config.crossOrigin}),
      entry,
      files,
      mountSelector: config.mountSelector ?? `#loopress-app-${name}`,
      name,
      routing: 'hash',
    },
  }
}
