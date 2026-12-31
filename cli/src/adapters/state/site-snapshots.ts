import {z} from 'zod'

import type {ResourceState} from '../../core/diff-state.js'

import {errorMessage} from '../../utils/narrow.js'
import {isApplicative404, isForbiddenError, isNotFoundError, type WpClient} from '../wordpress/wp-client.js'
import {listSnapshots, readSnapshot, type Snapshot, type SnapshotSummary, stateToRecord} from './snapshot-store.js'

// Snapshots kept on the site (plugin route `loopress/v1/snapshots`, a table of its own, scoped
// by the site's URL), so a rollback and the outside-edit guard work from CI, a teammate's laptop
// and an MCP push. `.loopress/snapshots/` stays the local cache and is read first. The site
// knows its own URL, so the environment name is never sent: one site is one environment.
const ROUTE = 'loopress/v1/snapshots'
const NOT_FOUND = 'Snapshot not found'

// PHP encodes an empty array as `[]`: the state before a first push, or after the last removal.
const RECORD = z.preprocess((value) => (Array.isArray(value) && value.length === 0 ? {} : value), z.record(z.string(), z.unknown()))

const SITE_SNAPSHOT = z.object({
  after: RECORD,
  before: RECORD,
  createdAt: z.string(),
  id: z.number(),
  payload: RECORD.nullish(),
  resource: z.string(),
})

const SITE_SUMMARY = z.object({createdAt: z.string(), id: z.number()})
const SITE_SUMMARIES = z.object({snapshots: z.array(SITE_SUMMARY)})

export type SiteContext = {siteUrl: string; warn: (message: string) => void; wp: WpClient}

// A CLI against a plugin without the routes keeps its local snapshots, with one warning per run.
let warnedUnsupported = false

export function resetSiteSnapshotWarning(): void {
  warnedUnsupported = false
}

function warnUnsupported({siteUrl, warn}: SiteContext): void {
  if (warnedUnsupported) return
  warnedUnsupported = true
  warn(`${siteUrl} runs a Loopress plugin without site-side snapshots: rollback and the outside-edit check only see this machine's snapshots. Update the plugin to keep them on the site.`)
}

// A bare 404 is the route missing (older plugin), the plugin's own 404 is a missing snapshot.
function isUnsupported(error: unknown): boolean {
  return isNotFoundError(error) && !isApplicative404(error, NOT_FOUND)
}

// Best effort: the push already landed, a failure only warns.
export async function sendSiteSnapshot(
  context: SiteContext,
  snapshot: {afterState: ResourceState; beforeState: ResourceState; payload?: Record<string, unknown>; resource: string},
): Promise<void> {
  const after = stateToRecord(snapshot.afterState)
  const before = stateToRecord(snapshot.beforeState)
  // A push that changed nothing is no restore point, and ten of them would push the real ones out.
  if (JSON.stringify(after) === JSON.stringify(before) && !snapshot.payload) return

  try {
    await context.wp.post(ROUTE, {
      after,
      before,
      resource: snapshot.resource,
      ...(snapshot.payload && {payload: snapshot.payload}),
    })
  } catch (error) {
    if (isUnsupported(error)) {
      warnUnsupported(context)
      return
    }

    context.warn(`Could not store the rollback snapshot on ${context.siteUrl}: ${errorMessage(error)}`)
  }
}

// Undefined when the site cannot say (old plugin, failed request): callers behave as without.
async function listSiteSnapshots(context: SiteContext, resource: string): Promise<SnapshotSummary[] | undefined> {
  try {
    const parsed = SITE_SUMMARIES.parse(await context.wp.get(`${ROUTE}?resource=${encodeURIComponent(resource)}`, {timeoutMs: 10_000}))
    return parsed.snapshots.map(({createdAt, id}) => ({createdAt, environment: context.siteUrl, id: String(id), resource}))
  } catch (error) {
    if (isUnsupported(error)) warnUnsupported(context)
    return undefined
  }
}

// Undefined: a snapshot of another resource, never a restore point for this one. Throws when the
// site does not give it back.
async function fetchSiteSnapshot(context: SiteContext, resource: string, id: string): Promise<(Snapshot & {id: string}) | undefined> {
  const row = SITE_SNAPSHOT.parse(await context.wp.get(`${ROUTE}/${encodeURIComponent(id)}`, {timeoutMs: 10_000}))
  if (row.resource !== resource) return undefined
  return {
    afterState: row.after,
    beforeState: row.before,
    createdAt: row.createdAt,
    environment: context.siteUrl,
    id,
    ...(row.payload && {payload: row.payload}),
    resource,
  }
}

async function readSiteSnapshot(context: SiteContext, resource: string, id: string): Promise<(Snapshot & {id: string}) | undefined> {
  try {
    return await fetchSiteSnapshot(context, resource, id)
  } catch (error) {
    // The snapshot is there and the site says why it does not give it back.
    if (isForbiddenError(error)) throw error
    if (isUnsupported(error)) warnUnsupported(context)
    return undefined
  }
}

// Newest first. The local cache answers when it has any, else the site's copies.
export async function listSnapshotsWithSite(context: SiteContext, rootDir: string, resource: string, environment: string): Promise<SnapshotSummary[]> {
  const local = await listSnapshots(rootDir, resource, environment)
  if (local.length > 0) return local
  return (await listSiteSnapshots(context, resource)) ?? []
}

// Same contract as `readSnapshot`: the latest one when `id` is undefined, else that one. Local
// first, then the site. The original local error stays when the site has nothing either.
export async function readSnapshotWithSite(
  context: SiteContext,
  rootDir: string,
  resource: string,
  environment: string,
  id?: string,
): Promise<Snapshot & {id: string}> {
  try {
    return await readSnapshot(rootDir, resource, environment, id)
  } catch (error) {
    const siteId = id ?? (await listSiteSnapshots(context, resource))?.at(0)?.id
    const fromSite = siteId === undefined ? undefined : await readSiteSnapshot(context, resource, siteId)
    if (fromSite) return fromSite
    throw error
  }
}

// The site dates its snapshots `Y-m-d H:i:s` in UTC, this machine in ISO 8601.
export function timeOf(date: string): number {
  return Date.parse(`${date.replace(' ', 'T').replace('Z', '')}Z`)
}

// Every finished snapshot there is: the site's, which has every machine's pushes, and this
// machine's (a plugin without the routes, a failed upload). Newest first, read as they are asked for.
// A listed one that cannot be read throws: the older ones would stand in for it.
export async function* eachSnapshot(context: SiteContext, rootDir: string, resource: string, environment: string): AsyncGenerator<Snapshot> {
  const site = ((await listSiteSnapshots(context, resource)) ?? []).map((summary) => ({...summary, read: () => fetchSiteSnapshot(context, resource, summary.id)}))
  const local = (await listSnapshots(rootDir, resource, environment))
    .filter(({unfinished}) => !unfinished)
    .map((summary) => ({...summary, read: () => readSnapshot(rootDir, resource, environment, summary.id)}))

  for (const {read} of [...site, ...local].toSorted((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt))) {
    // eslint-disable-next-line no-await-in-loop -- one at a time, the caller stops as soon as it can
    const snapshot = await read()
    if (snapshot) yield snapshot
  }
}

// `--clear`: the site's snapshots of this resource (the plugin only touches rows of its own URL).
export async function clearSiteSnapshots(context: SiteContext, resource: string): Promise<number | undefined> {
  try {
    const result = z.object({deleted: z.number()}).parse(await context.wp.delete(`${ROUTE}?resource=${encodeURIComponent(resource)}`))
    return result.deleted
  } catch (error) {
    if (isUnsupported(error)) {
      warnUnsupported(context)
      return undefined
    }

    throw error
  }
}
