import {Buffer} from 'node:buffer'

// What a pull of one directory does, computed before anything is written (rule 6): which local
// files it creates, changes or deletes, which it refuses to touch and why, and which keys become
// the last-seen baseline. Pure: every input is read by the caller, every output is applied by
// the caller (LoopressCommand.pullDirectory, LoopressCommand.pullFiles). Every path is relative
// to the pulled directory, '/'-joined: for the files at the root of a project (composer.json,
// loopress.json), the project root.

// A file the resource would write. `content: null`: the file must not exist (removed silently,
// e.g. the menu locations of a theme that has none). `read`: content too large to hold every file
// of the pull in memory at once (an app's assets), known by its SHA-256 and read only to be
// written, once the plan is applied.
export type PlannedFile = {content: null | Uint8Array; path: string} | {path: string; read: () => Promise<Uint8Array>; sha256: string}

// A file a pull writes: its bytes, or the reader of a deferred file.
export type PlannedWrite = {content: Uint8Array; path: string} | {path: string; read: () => Promise<Uint8Array>}

export type PullPlanInput = {
  // The files the resource would write. Left out (a dry run, which never renders them): the plan
  // still lists the orphans and the guarded files, never a write.
  files?: PlannedFile[]
  // Where Git stands. `repo`: the uncommitted files (modified, staged, untracked, deleted) under
  // the directory, by path, with the name to show. `none`: not in a repository (or no git), the
  // name to show of every file under the directory, all of them protected.
  git: {dirty: ReadonlyMap<string, string>; status: 'repo'} | {names: ReadonlyMap<string, string>; status: 'none'}
  // The keys the site holds now: their files are never orphans, and they become the baseline.
  keep: ReadonlySet<string>
  // The files the orphan matcher recognizes, with their key (the bare key, no scope). A `file` can
  // be a folder (a block, an app): it holds local work when any file under it does.
  keyed: ReadonlyArray<{file: string; key: string}>
  // Every file under the directory and its bytes, the ones a write is compared to.
  onDisk: ReadonlyMap<string, Uint8Array>
  // The SHA-256 (hex) of the files on disk a deferred write (`read`) is compared to.
  onDiskSha256?: ReadonlyMap<string, string>
  // --overwrite: nothing is refused, nothing is guarded.
  overwrite: boolean
  // The prefix of the recorded keys this pull covers (`<type>/` for ACF), '' for none.
  scope: string
  // The keys the site held at the last pull or push from this machine, recorded with their scope.
  // Empty when nothing was recorded (a fresh clone): no file is an orphan.
  seen: Pick<ReadonlySet<string>, 'has'>
}

export type PullPlan = {
  // Files whose bytes change. `create`: not on disk yet.
  changes: Array<PlannedWrite & {status: 'change' | 'create'}>
  // The protected files a dry run lists, whether or not this pull touches them. Undefined when
  // nothing is protected (--overwrite, a clean tree).
  guarded: undefined | {names: string[]; outsideGit: boolean}
  // Orphans that are protected (uncommitted, or any existing file outside Git): left on disk, the
  // pull goes on. --overwrite turns them back into orphans.
  kept: string[]
  // The recorded keys of the orphans: kept in the baseline when their removal is declined.
  orphanKeys: Set<string>
  // Recognized files whose key the site held and no longer does: deleted, once confirmed.
  orphans: string[]
  // The protected files this pull would change or delete, and the flag that accepts them.
  // Undefined when nothing is refused: the pull goes on.
  refused: undefined | {flag: '--overwrite'; names: string[]; outsideGit: boolean}
  // Files the resource says must not exist and that do: deleted with no prompt.
  removals: string[]
  // The keys that become the last-seen baseline once the pull is written: the site's, and the
  // kept orphans'.
  seenKeys: Set<string>
  // Recognized files the site never had: kept, and listed.
  unpushed: string[]
}

function same(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  return a === undefined || b === undefined ? a === b : Buffer.compare(a, b) === 0
}

// What writing one file changes on disk: nothing, a write (`create` when the file is not there
// yet), or a removal.
function diskChange(file: PlannedFile, {onDisk, onDiskSha256}: PullPlanInput): PullPlan['changes'][number] | undefined | {remove: string} {
  const {path} = file
  if ('read' in file) {
    const current = onDiskSha256?.get(path)
    return current === file.sha256 ? undefined : {path, read: file.read, status: current === undefined ? 'create' : 'change'}
  }

  const current = onDisk.get(path)
  if (file.content === null) return current === undefined ? undefined : {remove: path}
  return same(current, file.content) ? undefined : {content: file.content, path, status: current === undefined ? 'create' : 'change'}
}

export function planPull(input: PullPlanInput): PullPlan {
  const {git, keep, scope, seen} = input
  const changes: PullPlan['changes'] = []
  const removals: string[] = []
  for (const file of input.files ?? []) {
    const change = diskChange(file, input)
    if (change === undefined) continue
    if ('remove' in change) removals.push(change.remove)
    else changes.push(change)
  }

  // Protected: under Git, the uncommitted files (#529). Outside Git, every existing file.
  const outsideGit = git.status === 'none'
  const byGit = git.status === 'repo' ? git.dirty : git.names
  const protectedNames = input.overwrite ? new Map<string, string>() : byGit
  const guarded = protectedNames.size === 0 ? undefined : {names: protectedNames.values().toArray(), outsideGit}
  // A folder holds local work when any file under it does.
  const holdsLocalWork = (file: string) => protectedNames.has(file) || protectedNames.keys().some((path) => path.startsWith(`${file}/`))

  const missing = input.keyed.filter(({key}) => !keep.has(key))
  // Rule 6: a file the site never had is never deleted, and with nothing recorded every file is kept.
  const wasSeen = ({key}: {key: string}) => seen.has(`${scope}${key}`)
  const gone = missing.filter((entry) => wasSeen(entry)).map(({file}) => file)
  // An orphan holding local work is kept rather than refusing the whole pull: nothing of it is lost.
  const orphans = gone.filter((file) => !holdsLocalWork(file))
  const kept = gone.filter((file) => holdsLocalWork(file))
  const unpushed = missing.filter((entry) => !wasSeen(entry)).map(({file}) => file)
  // A kept orphan stays in the baseline: the next pull, --overwrite or once committed, still
  // knows the site had it and removes it.
  const keptKeys = input.keyed.filter(({file}) => kept.includes(file)).map(({key}) => key)
  const seenKeys = new Set([...keep, ...keptKeys].map((key) => `${scope}${key}`))
  const orphanKeys = new Set(input.keyed.filter(({file}) => orphans.includes(file)).map(({key}) => `${scope}${key}`))

  // Only the protected files this pull changes or deletes are refused (#625): one it leaves as it
  // is, or rewrites with the same bytes, never stops it.
  const touched = new Set([...changes.map(({path}) => path), ...removals])
  const refusedNames = [...protectedNames].filter(([path]) => touched.has(path)).map(([, name]) => name)
  const refused = refusedNames.length === 0 ? undefined : {flag: '--overwrite' as const, names: refusedNames, outsideGit}

  return {changes, guarded, kept, orphanKeys, orphans, refused, removals, seenKeys, unpushed}
}
