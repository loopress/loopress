import {extname} from 'node:path'

import {readdirTolerant, walkFiles} from '../adapters/files/readdir-tolerant.js'
import {planPull, type PullPlan} from './pull-plan.js'

// A local file whose identity is no longer in the current remote list belongs to something
// deleted on WordPress. Left on disk, it would silently come back to life on the next push.
// Only files matching the naming convention pull/push themselves produce are candidates: the
// matcher returns null for anything else, so a hand-created file with an unrelated name is
// never at risk of being picked up. ENOENT on the directory means "nothing pulled yet",
// therefore no orphans.
export type OrphanMatcher = {
  // Accepted extensions, with the leading dot (e.g. ['.json']).
  extensions: string[]
  // Extracts the file's identity from its basename without extension; null = not ours.
  key(base: string): null | string
  // Defaults to false: a flat directory listing. Only the api resource type needs true, path-
  // param route files can live in subdirectories, e.g. api/invoice-pdf/[order_id].php.
  recursive?: boolean
}

// `seen`: the identities the site held at the last pull or push from this machine. A local
// file is an orphan only when its key is in it (it existed on the site and is gone). A file
// never on the site is kept (see `findUnpushedFiles`), and with no `seen` at all (a fresh
// clone) every file is kept. Left out, the older behavior: any key missing from `keep`.
// The rule itself lives in the pull plan (core/pull-plan.ts), these read it for one directory.
export async function findOrphanedFiles(dir: string, keep: Set<string>, matcher: OrphanMatcher, seen?: Pick<Set<string>, 'has'>): Promise<string[]> {
  return (await orphanPlan(dir, keep, matcher, seen ?? EVERY_KEY)).orphans
}

// The files `findOrphanedFiles` keeps because the site never had them.
export async function findUnpushedFiles(dir: string, keep: Set<string>, matcher: OrphanMatcher, seen: Pick<Set<string>, 'has'>): Promise<string[]> {
  return (await orphanPlan(dir, keep, matcher, seen)).unpushed
}

const EVERY_KEY = {has: () => true}

async function orphanPlan(dir: string, keep: Set<string>, matcher: OrphanMatcher, seen: Pick<Set<string>, 'has'>): Promise<PullPlan> {
  return planPull({git: {dirty: new Map(), status: 'repo'}, keep, keyed: await keyedFiles(dir, matcher), onDisk: new Map(), overwrite: true, scope: '', seen})
}

export async function keyedFiles(dir: string, matcher: OrphanMatcher): Promise<Array<{file: string; key: string}>> {
  // walkFiles already returns '/'-joined identities regardless of platform: matched against
  // `keep`, filenames the server sends with '/', never the OS separator.
  const files = matcher.recursive ? await walkFiles(dir) : await readdirTolerant(dir)

  return files.flatMap((file) => {
    const ext = extname(file)
    if (!matcher.extensions.includes(ext)) return []

    const key = matcher.key(file.slice(0, -ext.length))
    return key === null ? [] : [{file, key}]
  })
}

// The `<id>-<slug>.*` filename convention: the numeric prefix is the identity.
export function numericPrefixKey(base: string): null | string {
  const match = /^(\d+)-/u.exec(base)
  return match?.[1] ?? null
}

// The `<key>.<ext>` filename convention: the whole basename is the identity.
export function basenameKey(base: string): string {
  return base
}
