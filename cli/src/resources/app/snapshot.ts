import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import pMap from 'p-map'
import {z} from 'zod'

import type {ResourceState} from '../../core/diff-state.js'
import type {RollbackRestore} from '../../core/rollback-command.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {listSnapshots, readSnapshot, type Snapshot} from '../../adapters/state/snapshot-store.js'
import {isNotFoundError, type WpClient} from '../../adapters/wordpress/wp-client.js'
import {errorMessage, isRecord} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'
import {APP_CONFIG_FILENAME, type AppManifest, loadAppManifest} from './manifest.js'

// The snapshot resource of `lps app push`.
export const APP_RESOURCE = 'app'

// The most bundle bytes (base64, both builds) one app snapshot keeps. A push whose bundles are
// larger keeps none, and says so: the snapshot store is plain JSON files on the developer's machine.
export const APP_SNAPSHOT_MAX_BYTES = 25 * 1024 * 1024

const FILE = z.object({path: z.string(), sha256: z.string()})
const FILES = z.object({files: z.array(FILE)})
const BUNDLE = z.object({buildId: z.string(), files: z.record(z.string(), z.string())})
const APP_BUNDLES = z.record(z.string(), z.object({after: BUNDLE, before: BUNDLE.optional()}))
const APP_PAYLOAD = z.object({bundles: APP_BUNDLES, created: z.array(z.string()).optional(), missing: z.record(z.string(), z.string()).optional()})

// One app's built files, base64 by path, with the build id they make.
export type AppBundle = z.infer<typeof BUNDLE>
export type AppBundles = z.infer<typeof APP_BUNDLES>
export type AppPayload = z.infer<typeof APP_PAYLOAD>

type RemoteApp = {committed: boolean; name: string}
type RemoteManifest = Partial<AppManifest> & {crossOrigin?: null | string; intact?: boolean}

// The manifest the site serves (AppsController::get_manifest), as compared and committed back.
export function manifestState(manifest: RemoteManifest): Record<string, unknown> {
  return {
    buildId: manifest.buildId ?? null,
    crossOrigin: manifest.crossOrigin ?? null,
    entry: manifest.entry ?? {scripts: [], styles: []},
    files: manifest.files ?? [],
    mountSelector: manifest.mountSelector ?? null,
    routing: manifest.routing ?? 'hash',
  }
}

// Every committed app on the site, keyed by name. An app uploaded but never committed has no
// manifest to restore, it is left out, but still added to `names` (every app on the site) when given.
// `broken`: marks an app whose files are not those of its committed build (a push cut during its
// upload, a file edited on the server), which its manifest alone does not show. `all`: any app.
export async function appsState(wp: WpClient, names?: Set<string>, broken: 'all' | Set<string> = new Set()): Promise<ResourceState> {
  const state: ResourceState = new Map()
  const apps = await wp.get<RemoteApp[]>('loopress/v1/apps')
  for (const app of apps) names?.add(app.name)
  const manifests = await Promise.all(
    apps
      .filter((app) => app.committed)
      .map(async (app) => {
        try {
          return [app.name, await wp.get<RemoteManifest>(`loopress/v1/apps/${app.name}/manifest`)] as const
        } catch (error) {
          if (!isNotFoundError(error)) throw error
          return null
        }
      }),
  )
  for (const entry of manifests) if (entry !== null) state.set(entry[0], {...manifestState(entry[1]), ...((broken === 'all' || broken.has(entry[0])) && entry[1].intact === false && {intact: false})})

  return state
}

// Files sent by a push or a rollback that did not reach its commit: the committed build is still the
// expected one, so it is no outside change, only something to restore.
export function matchBrokenApps(expected: ResourceState, current: ResourceState): ResourceState {
  const matched = new Map(expected)
  for (const [name, app] of current) {
    if (!isRecord(app) || app.intact !== false) continue
    const manifest = Object.fromEntries(Object.entries(app).filter(([key]) => key !== 'intact'))
    if (isDeepStrictEqual(manifest, expected.get(name))) matched.set(name, app)
  }

  return matched
}

// The apps of the directory as `lps app push` would commit them, read from the committed dist/
// (`lps diff` never runs a build). An app with no build there is left out, with a warning.
async function localAppsState(dir: string, onWarn: (message: string) => void): Promise<ResourceState> {
  const state: ResourceState = new Map()
  const entries = await readdirTolerant(dir, {withFileTypes: true})
  const names = entries.filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, APP_CONFIG_FILENAME))).map((entry) => entry.name)
  const loaded = await Promise.all(
    names.map(async (dirName) => {
      try {
        return (await loadAppManifest(join(dir, dirName), dirName)).manifest
      } catch (error) {
        onWarn(`${dirName}: ${errorMessage(error)}`)
        return null
      }
    }),
  )
  for (const manifest of loaded) if (manifest) state.set(manifest.name, manifestState(manifest))

  return state
}

function bundledApps(payload: Record<string, unknown> | undefined): Set<string> {
  const bundles = APP_BUNDLES.safeParse(payload?.bundles)
  return new Set(bundles.success ? Object.keys(bundles.data) : [])
}

export const appProvider: ResourceStateProvider = {
  dirKind: 'app',
  local: localAppsState,
  // With a payload (a rollback), a broken app it kept a bundle of counts as different: it has files
  // to put back. Another one has nothing to restore from and stays out of the plan. Without `ids`
  // (`lps diff`), every broken app is drift: a push would send its files again.
  remote: async (wp, _onWarn, _dir, ids, payload) => appsState(wp, undefined, ids ? bundledApps(payload) : 'all'),
  resource: APP_RESOURCE,
  title: 'Apps',
}

function buildIdOf(value: unknown): string | undefined {
  return isRecord(value) && typeof value.buildId === 'string' ? value.buildId : undefined
}

export async function readBundle(distDir: string, manifest: AppManifest): Promise<AppBundle> {
  const files: Record<string, string> = Object.fromEntries(
    await Promise.all(manifest.files.map(async (file) => [file.path, (await readFile(join(distDir, file.path))).toString('base64')] as const)),
  )
  return {buildId: manifest.buildId, files}
}

// The bundle of `name` with this build id kept by a snapshot of this machine, newest first:
// the one a push sent, or the one before it (put back by a rollback since).
async function findBundle(rootDir: string, environment: string, name: string, buildId: string): Promise<AppBundle | undefined> {
  const summaries = await listSnapshots(rootDir, APP_RESOURCE, environment)
  // One snapshot at a time, stopping at the first match: each holds whole bundles.
  const search = async (index: number): Promise<AppBundle | undefined> => {
    const summary = summaries[index]
    if (!summary) return undefined
    const snapshot = await readSnapshot(rootDir, APP_RESOURCE, environment, summary.id)
    const bundles = APP_BUNDLES.safeParse(snapshot.payload?.bundles)
    const entry = bundles.success ? own(bundles.data, name) : undefined
    return [entry?.after, entry?.before].find((bundle) => bundle?.buildId === buildId) ?? search(index + 1)
  }

  return search(0)
}

// The build `lps app push` is about to replace (`before`, the site's committed manifest), read
// before the upload overwrites it: from an earlier snapshot of this machine when one has it,
// otherwise from the site. Only the files the new build overwrites or drops are fetched, the
// others are the same bytes as in dist/. Undefined when the push replaces nothing (a new app,
// the same build). Throws when the site cannot give a file back as its manifest lists it.
export async function replacedBundle(options: {
  after: AppManifest
  before: unknown
  distDir: string
  environment: string
  rootDir: string
  wp: WpClient
}): Promise<AppBundle | undefined> {
  const {after, before, distDir, environment, rootDir, wp} = options
  const buildId = buildIdOf(before)
  if (buildId === undefined || buildId === after.buildId) return undefined

  const kept = await findBundle(rootDir, environment, after.name, buildId)
  if (kept) return kept

  const unchanged = new Map(after.files.map((file) => [file.path, file.sha256]))
  const files: Record<string, string> = {}
  // One asset at a time: an app can ship hundreds, not hundreds of requests at once on the site.
  await pMap(filesOf(before), async (file) => {
    if (unchanged.get(file.path) === file.sha256) {
      files[file.path] = (await readFile(join(distDir, file.path))).toString('base64')
      return
    }

    const {content} = await wp.get<{content: string}>(`loopress/v1/apps/${after.name}/asset?path=${encodeURIComponent(file.path)}`)
    if (createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex') !== file.sha256) {
      throw new Error(`${file.path} on the site does not match the build it has committed`)
    }

    files[file.path] = content
  }, {concurrency: 1})

  return {buildId, files}
}

export function megabytes(size: number): string {
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

// An own entry of a record keyed by app name: `constructor` is a valid app name.
function own<T>(record: Record<string, T> | undefined, name: string): T | undefined {
  return record && Object.hasOwn(record, name) ? record[name] : undefined
}

function bundleBytes(bundle: AppBundle): number {
  return Object.values(bundle.files).reduce((total, content) => total + content.length, 0)
}

// The snapshot payload of one `lps app push`: each pushed app's bundle and the bundle it
// replaced (see replacedBundle), the apps it created (a rollback removes them) and, by app,
// why the replaced build has no copy (`missing`). Above APP_SNAPSHOT_MAX_BYTES (`overCap`) no
// bundle is kept: a rollback still removes the created apps, and refuses the others.
export function appSnapshotPayload(options: {
  created: string[]
  missing: Record<string, string>
  pushed: AppBundles
  replaced: Record<string, AppBundle>
}): {bytes: number; overCap: boolean; payload: AppPayload} {
  const {created, missing, pushed, replaced} = options
  const bundles: AppBundles = {}
  let bytes = 0
  for (const [name, {after}] of Object.entries(pushed)) {
    const before = own(replaced, name)
    bundles[name] = {after, ...(before && {before})}
    bytes += bundleBytes(after) + (before ? bundleBytes(before) : 0)
  }

  if (bytes <= APP_SNAPSHOT_MAX_BYTES) return {bytes, overCap: false, payload: {bundles, created, missing}}

  const reason = `the bundles of that push took ${megabytes(bytes)}, above the ${megabytes(APP_SNAPSHOT_MAX_BYTES)} a snapshot keeps`
  return {
    bytes,
    overCap: true,
    payload: {bundles: {}, created, missing: {...missing, ...Object.fromEntries(Object.keys(pushed).map((name) => [name, reason]))}},
  }
}

// The snapshot payload of `lps app rm`: the committed build of the app, read from the site before
// it is deleted (the files are the only copy). Kept as the `before` bundle, the one a rollback
// uploads. Above APP_SNAPSHOT_MAX_BYTES, or when the site cannot give a file back, no bundle is
// kept and `missing` says why: a rollback then refuses instead of restoring a partial app.
export async function removedAppPayload(wp: WpClient, name: string, manifest: unknown): Promise<{overCap: string | undefined; payload: AppPayload}> {
  const buildId = buildIdOf(manifest)
  if (buildId === undefined) return {overCap: undefined, payload: {bundles: {}}}

  const list = filesOf(manifest)
  const files: Record<string, string> = {}
  // One asset at a time, stopping once the build is over the cap: returns that reason, if any.
  const fetchFrom = async (index: number, bytesBefore: number): Promise<string | undefined> => {
    const file = list[index]
    if (!file) return undefined
    const {content} = await wp.get<{content: string}>(`loopress/v1/apps/${name}/asset?path=${encodeURIComponent(file.path)}`)
    const bytes = bytesBefore + content.length
    // The site's committed manifest names the build: a file with other bytes comes from a push that never committed.
    if (createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex') !== file.sha256) {
      throw new Error(`${file.path} on the site does not match the build it has committed`)
    }

    if (bytes > APP_SNAPSHOT_MAX_BYTES) return `its build took more than ${megabytes(APP_SNAPSHOT_MAX_BYTES)}, above what a snapshot keeps`

    files[file.path] = content
    return fetchFrom(index + 1, bytes)
  }

  try {
    const reason = await fetchFrom(0, 0)
    if (reason !== undefined) return {overCap: reason, payload: {bundles: {}, missing: {[name]: reason}}}
  } catch (error) {
    const reason = `the site could not give its files back: ${error instanceof Error ? error.message : String(error)}`
    return {overCap: reason, payload: {bundles: {}, missing: {[name]: reason}}}
  }

  const bundle = {buildId, files}
  return {overCap: undefined, payload: {bundles: {[name]: {after: {buildId: '', files: {}}, before: bundle}}}}
}

function filesOf(value: unknown): Array<{path: string; sha256: string}> {
  const parsed = FILES.safeParse(value)
  return parsed.success ? parsed.data.files : []
}

// The apps the push of this snapshot created, the ones its rollback removes.
export function createdApps(snapshot: Snapshot): string[] {
  return APP_PAYLOAD.safeParse(snapshot.payload).data?.created ?? []
}

// Puts back each app's previous build: uploads every file of it, then commits the previous
// manifest (the site then removes what that build does not have, keeping one generation of
// grace), and removes the apps that push created (`remove`). Refuses before writing anything
// when the snapshot has no full copy of a build to put back.
export const restoreApps: RollbackRestore = async ({ids, log, remove = [], snapshot, wp}) => {
  const payload = APP_PAYLOAD.safeParse(snapshot.payload).data
  const bundles = payload?.bundles ?? {}
  const plan: Array<{bundle: AppBundle; files: Array<{path: string}>; manifest: Record<string, unknown>; name: string}> = []
  const missing: string[] = []

  for (const name of ids) {
    const manifest = snapshot.beforeState[name]
    const buildId = buildIdOf(manifest)
    const entry = own(bundles, name)
    const bundle = [entry?.before, entry?.after].find((candidate) => candidate !== undefined && candidate.buildId === buildId)
    // Every file, not only those the committed manifest lists with another hash: a push that
    // failed before its commit can leave other bytes on disk under a committed path.
    const files = filesOf(manifest)
    const absent = bundle ? files.find((file) => bundle.files[file.path] === undefined) : undefined
    if (absent !== undefined || !bundle || !isRecord(manifest)) {
      const reason = own(payload?.missing, name) ?? (absent ? `the snapshot has no copy of ${absent.path}` : 'the snapshot has no copy of it')
      missing.push(`${name} (${reason})`)
      continue
    }

    plan.push({bundle, files, manifest, name})
  }

  if (missing.length > 0) {
    throw new Error(
      `No copy of the build the site had before that push for ${missing.join(', ')}. Nothing was changed: ` +
        'check out that build in Git and run `lps app push` instead.',
    )
  }

  await pMap(plan, async ({bundle, files, manifest, name}) => {
    await pMap(
      files,
      (file) => wp.put(`loopress/v1/apps/${name}/assets`, {content: bundle.files[file.path], encoding: 'base64', path: file.path}),
      {concurrency: 1},
    )

    const {crossOrigin, ...rest} = manifest
    await wp.post(`loopress/v1/apps/${name}/commit`, {...rest, ...(typeof crossOrigin === 'string' && {crossOrigin}), name})
    log(`${name}: uploaded ${pluralize(files.length, 'file')}, committed build ${buildIdOf(manifest)}`)
  }, {concurrency: 1})

  await pMap(remove, async (name) => {
    await wp.delete(`loopress/v1/apps/${name}`)
    log(`${name}: removed, that push created it`)
  }, {concurrency: 1})
}
