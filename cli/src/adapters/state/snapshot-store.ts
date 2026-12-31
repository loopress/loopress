import {mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import pMap from 'p-map'
import {z} from 'zod'

import type {ResourceState} from '../../core/diff-state.js'

import {errorCode} from '../../utils/narrow.js'

// How many snapshots `writeSnapshot` keeps per resource before pruning the oldest, so the
// cache directory doesn't grow without bound across a project's lifetime.
export const SNAPSHOT_RETENTION = 10

// One `lps <resource> push` recorded as a restore point. `beforeState` is the remote state
// read immediately before that push (the "left" side `lps diff` would have shown); `afterState`
// is the local state that was about to be pushed (the "right" side). Rolling back restores
// `beforeState`; comparing the environment's *current* state against `afterState` at rollback
// time is what detects whether anything else touched the environment since.
//
// `unfinished`: saved before the push's first write, and still there because the push never completed
// it (killed, or its read of the site after the writes failed). Its `afterState` is the `beforeState`:
// what landed is unknown. `writes` are the ids the push was writing or deleting (undefined: any of
// them, a Composer run), `planned` the values it was writing, when the files tell. `rollbackOf`: the
// push was the write of a rollback to that snapshot.
const UNFINISHED = z.object({
  planned: z.record(z.string(), z.unknown()),
  // When the push read `beforeState`, earlier than `createdAt`: a pull can land in between.
  readAt: z.string().optional(),
  rollbackOf: z.string().optional(),
  writes: z.array(z.string()).optional(),
})

const SNAPSHOT = z.object({
  afterState: z.record(z.string(), z.unknown()),
  beforeState: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  environment: z.string(),
  // What the push sent that the site can't give back, for a resource whose state is only
  // hashes there (the theme CSS, see commands/theme/child/push.ts).
  payload: z.record(z.string(), z.unknown()).optional(),
  resource: z.string(),
  unfinished: UNFINISHED.optional(),
})

export type Snapshot = z.infer<typeof SNAPSHOT>
export type Unfinished = z.infer<typeof UNFINISHED>

export type SnapshotSummary = {createdAt: string; environment: string; id: string; resource: string; unfinished?: true}

// `ResourceState` (a Map, for O(1) lookups during comparison) has no direct JSON
// representation; snapshots round-trip through a plain object instead. Keys are sorted so two
// snapshots of the same state serialize identically (stable diffs, deterministic tests).
export function stateToRecord(state: ResourceState): Record<string, unknown> {
  return Object.fromEntries([...state].toSorted(([a], [b]) => a.localeCompare(b)))
}

export function recordToState(record: Record<string, unknown>): ResourceState {
  return new Map(Object.entries(record))
}

// Environment names are free text (whatever `lps project config` was given), not guaranteed to
// be filesystem-safe path segments; anything outside a conservative safe set becomes '-'.
export function sanitizeForPath(name: string): string {
  return name.replaceAll(/[^\w-]/gu, '-')
}

// Scoped by environment, not just resource: a project with multiple environments (staging,
// production, ...) sharing one rootDir must never let a staging push's snapshot answer a
// production rollback, or a staging push's retention prune a production restore point.
function snapshotsDir(rootDir: string, resource: string, environment: string): string {
  return join(rootDir, '.loopress', 'snapshots', resource, sanitizeForPath(environment))
}

function snapshotPath(rootDir: string, resource: string, environment: string, id: string): string {
  return join(snapshotsDir(rootDir, resource, environment), `${id}.json`)
}

function isEnoent(error: unknown): boolean {
  return errorCode(error) === 'ENOENT'
}

function isEexist(error: unknown): boolean {
  return errorCode(error) === 'EEXIST'
}

// Snapshot ids are the millisecond timestamp they were written at: sortable, unique enough for
// a single-machine CLI run, and directly usable as `--to <id>`.
function isSnapshotFilename(name: string): boolean {
  return /^\d+\.json$/u.test(name)
}

// Writes a snapshot for `resource`/`environment`, then prunes down to `retain` (oldest first),
// so a project that pushes often never accumulates an unbounded `.loopress/snapshots/`
// directory. Returns the new snapshot's id.
//
// Ids are millisecond timestamps; two pushes of the same resource/environment landing in the
// same millisecond (only realistic from concurrent processes, never a single sequential CLI
// run) would otherwise silently overwrite one restore point with another. `wx` (exclusive
// create) turns that into a detected collision instead, retried against the next millisecond.
//
// `replaces`: the unfinished snapshot this one completes, removed once this one is on disk and
// before the pruning, so it never takes the place of a real one. An `unfinished` snapshot prunes
// nothing: its push may still turn out to write nothing.
export async function writeSnapshot(options: {
  afterState: ResourceState
  beforeState: ResourceState
  environment: string
  payload?: Record<string, unknown>
  replaces?: string | undefined
  resource: string
  retain?: number
  rootDir: string
  unfinished?: Unfinished
}): Promise<string> {
  const {afterState, beforeState, environment, payload, replaces, resource, retain = SNAPSHOT_RETENTION, rootDir, unfinished} = options
  const dir = snapshotsDir(rootDir, resource, environment)
  await mkdir(dir, {recursive: true})
  await ignoreCacheDirInGit(rootDir)

  const snapshot: Snapshot = {
    afterState: stateToRecord(afterState),
    beforeState: stateToRecord(beforeState),
    createdAt: new Date().toISOString(),
    environment,
    ...(payload && {payload}),
    resource,
    ...(unfinished && {unfinished}),
  }
  const content = JSON.stringify(snapshot, null, 2) + '\n'

  // `wx` refuses a taken id: the next one is tried.
  const writeFree = async (id: number): Promise<number> => {
    const path = join(dir, `${id}.json`)
    try {
      await writeFile(path, content, {flag: 'wx'})
      return id
    } catch (error) {
      if (isEexist(error)) return writeFree(id + 1)
      // A full disk leaves a truncated file behind.
      await rm(path, {force: true}).catch(() => {/* the write's own error is the one to report */})
      throw error
    }
  }

  const id = await writeFree(Date.now())

  // The snapshot is saved: a failed cleanup of older ones must not report it as lost.
  try {
    if (replaces !== undefined) await deleteSnapshot(rootDir, resource, environment, replaces)
    if (!unfinished) await pruneSnapshots(rootDir, resource, environment, retain)
  } catch {
    // the next push prunes again
  }

  return String(id)
}

// `.loopress/` lives inside the user's project and holds the environment's full remote state
// (snippet code, form definitions, option values): a `git add .` must never pick it up. The
// directory ignores itself, the way `.pytest_cache` does, instead of relying on every project
// to add it to its own .gitignore. `wx` so a hand-edited file is never overwritten.
async function ignoreCacheDirInGit(rootDir: string): Promise<void> {
  try {
    await writeFile(join(rootDir, '.loopress', '.gitignore'), '# Written by the Loopress CLI: local rollback snapshots, never commit them.\n*\n', {flag: 'wx'})
  } catch (error) {
    if (!isEexist(error)) throw error
  }
}

// Newest first. A missing snapshots directory (never pushed, or pruned to nothing) reads as
// "no snapshots", not an error, the same ENOENT tolerance every resource-state provider gives
// a never-pulled local directory. `keepUnreadable` also lists the files that cannot be read, dated by
// their id, for a caller that must not take an older snapshot for them: reading one throws.
export async function listSnapshots(rootDir: string, resource: string, environment: string, {keepUnreadable = false}: {keepUnreadable?: boolean} = {}): Promise<SnapshotSummary[]> {
  const dir = snapshotsDir(rootDir, resource, environment)

  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch (error) {
    if (isEnoent(error)) return []
    throw error
  }

  const summaries: SnapshotSummary[] = []
  const snapshotFiles = entries.filter((entry) => isSnapshotFilename(entry))
  // One file at a time: a snapshot can hold a whole app build, never all of them in memory at once.
  await pMap(snapshotFiles, async (entry) => {
    const id = entry.slice(0, -'.json'.length)
    try {
      const raw: unknown = JSON.parse(await readFile(join(dir, entry), 'utf8'))
      const parsed = SNAPSHOT.parse(raw)
      summaries.push({createdAt: parsed.createdAt, environment: parsed.environment, id, resource, ...(parsed.unfinished && {unfinished: true as const})})
    } catch {
      // A corrupted or partially-written snapshot file (e.g. an interrupted write) is skipped
      // rather than failing the whole listing; it stays on disk for a human to inspect.
      if (keepUnreadable) summaries.push({createdAt: new Date(Number(id)).toISOString(), environment, id, resource})
    }
  }, {concurrency: 1})

  return summaries.toSorted((a, b) => Number(b.id) - Number(a.id))
}

// `id` undefined reads the most recent snapshot for this environment (the common
// `lps <resource> rollback` case). Throws a message ready to show the user directly: no
// snapshots at all for this environment, or that specific id missing (renamed, deleted, or
// written under a different resource/environment).
export async function readSnapshot(rootDir: string, resource: string, environment: string, id?: string): Promise<Snapshot & {id: string}> {
  let targetId = id
  if (targetId === undefined) {
    const latest = (await listSnapshots(rootDir, resource, environment)).at(0)
    if (!latest) {
      throw new Error(
        `No snapshots found for "${resource}" on "${environment}". A snapshot is written automatically by \`lps ${resource} push\`.`,
      )
    }

    targetId = latest.id
  }

  let raw: string
  try {
    raw = await readFile(snapshotPath(rootDir, resource, environment, targetId), 'utf8')
  } catch (error) {
    if (isEnoent(error)) {
      throw new Error(
        `Snapshot "${targetId}" not found for "${resource}" on "${environment}". Run \`lps ${resource} rollback --list\` to see what's available.`,
        {cause: error},
      )
    }

    throw error
  }

  try {
    return {...SNAPSHOT.parse(JSON.parse(raw)), id: targetId}
  } catch (error) {
    throw new Error(`The snapshot ${snapshotPath(rootDir, resource, environment, targetId)} cannot be read, it is damaged`, {cause: error})
  }
}

export async function deleteSnapshot(rootDir: string, resource: string, environment: string, id: string): Promise<void> {
  await rm(snapshotPath(rootDir, resource, environment, id), {force: true})
}

export async function pruneSnapshots(rootDir: string, resource: string, environment: string, retain: number): Promise<void> {
  const summaries = await listSnapshots(rootDir, resource, environment)
  const stale = summaries.slice(retain)
  await Promise.all(stale.map((summary) => rm(snapshotPath(rootDir, resource, environment, summary.id), {force: true})))
}

// `rollback --clear`: forgets this environment's local snapshots of `resource`. Returns how many.
export async function clearSnapshots(rootDir: string, resource: string, environment: string): Promise<number> {
  const summaries = await listSnapshots(rootDir, resource, environment)
  await rm(snapshotsDir(rootDir, resource, environment), {force: true, recursive: true})
  return summaries.length
}
