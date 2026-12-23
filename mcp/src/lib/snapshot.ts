import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join, relative} from 'node:path'
import {promisify} from 'node:util'

const execFileAsync = promisify(execFile)

// Large, machine-generated, or irrelevant to any push: copying them would make every preview
// slow for no gain.
const SKIP_TOP_LEVEL = new Set(['.git', 'node_modules', 'vendor', 'dist', '.next', 'coverage', '.turbo'])

// A loopress project (loopress.json plus api/, hooks/, snippets/, forms/, acf/ ...) is small by
// nature: PHP snippet files and JSON. If a filtered copy exceeds this, something unexpected is
// in the tree; fail loudly rather than freeze half of it.
const MAX_SNAPSHOT_BYTES = 50 * 1024 * 1024
const TOO_LARGE = 'Working directory is too large to snapshot for a safe apply. Run the push directly with the lps CLI.'

// Files git would track or could track: gitignored ones (build output, reports) are left out.
// Undefined when the directory is not a git work tree (or git is missing): the caller walks it.
async function listGitFiles(src: string): Promise<string[] | undefined> {
  try {
    const {stdout} = await execFileAsync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: src,
      maxBuffer: 256 * 1024 * 1024,
    })
    return stdout.split('\0').filter(Boolean)
  } catch {
    return undefined
  }
}

async function copyListed(src: string, dest: string, files: string[]): Promise<void> {
  const root = await realpath(src)
  // .loopress/ ignores itself (last-seen records, rollback snapshots) but push and rollback read it.
  // A symlinked .loopress/ is skipped, like any symlink: it could point outside the project.
  let bytes = (await lstat(join(src, '.loopress')).catch(() => undefined))?.isDirectory() ? await copyTree(join(src, '.loopress'), join(dest, '.loopress'), false) : 0
  for (const listed of files) {
    // git lists an untracked nested repo as `dir/`, and a submodule as its bare path.
    const file = listed.replace(/\/$/, '')
    if (SKIP_TOP_LEVEL.has(file.split('/')[0]) || file.split('/')[0] === '.loopress') continue

    const from = join(src, file)
    // Skip symlinks anywhere on the path (a tracked file under a dir later replaced by a symlink),
    // and files deleted but still listed, like copyTree does.
    if ((await realpath(from).catch(() => undefined)) !== join(root, file)) continue
    const info = await stat(from)

    if (info.isDirectory()) bytes += await copyTree(from, join(dest, file), true)
    else if (info.isFile()) {
      await mkdir(dirname(join(dest, file)), {recursive: true})
      await copyFile(from, join(dest, file))
      bytes += info.size
    }

    if (bytes > MAX_SNAPSHOT_BYTES) throw new Error(TOO_LARGE)
  }
}

async function copyTree(src: string, dest: string, filterTopLevel: boolean): Promise<number> {
  await mkdir(dest, {recursive: true})

  let bytes = 0
  for (const entry of await readdir(src, {withFileTypes: true})) {
    if (filterTopLevel && SKIP_TOP_LEVEL.has(entry.name)) continue

    const from = join(src, entry.name)
    const to = join(dest, entry.name)

    if (entry.isDirectory()) {
      bytes += await copyTree(from, to, false)
    } else if (entry.isFile()) {
      await copyFile(from, to)
      bytes += (await stat(from)).size
    }
    // Symlinks, sockets and fifos are skipped: a loopress project has none, and following a
    // symlink could pull in something huge or outside the tree.

    if (bytes > MAX_SNAPSHOT_BYTES) {
      throw new Error(TOO_LARGE)
    }
  }

  return bytes
}

/**
 * Copy the working directory to a throwaway temp dir. The two-call mutating handshake applies
 * from this copy, not a fresh disk read, so a file swapped between preview and confirm cannot
 * change what gets pushed (F28).
 *
 * ponytail: freezes `sourceDir` only. An `lps --path` pointing outside it, or a `loopress.json`
 * that repoints a resource dir elsewhere, is still read live at apply time. Tighten by having
 * the CLI emit a content digest the handshake can compare. Uses a hand-rolled recursive copy
 * because `fs.cp` is still flagged experimental at the package's Node floor.
 */
export async function createSnapshot(sourceDir: string): Promise<string> {
  const dest = await mkdtemp(join(tmpdir(), 'loopress-mcp-'))

  try {
    const listed = await listGitFiles(sourceDir)
    if (listed) await copyListed(sourceDir, dest, listed)
    else await copyTree(sourceDir, dest, true)
    // The command may need the project's git history (the deployment record names the commit).
    // A symlink keeps .git reachable without copying it; the walkers below skip symlinks.
    await symlink(join(sourceDir, '.git'), join(dest, '.git')).catch(() => {})
    origins.set(dest, {baseline: await hashTree(dest), source: sourceDir})
  } catch (error) {
    removeSnapshot(dest)
    throw error
  }

  return dest
}

/** Fire and forget: a leftover temp dir is harmless and the OS clears it eventually. */
export function removeSnapshot(dir: string): void {
  origins.delete(dir)
  void rm(dir, {force: true, recursive: true}).catch(() => {})
}

interface Origin {
  baseline: Map<string, string>
  source: string
}

// Snapshot dir -> the project it was taken from and the content hash of every file at that time.
const origins = new Map<string, Origin>()

async function hashFile(path: string): Promise<string | undefined> {
  try {
    return createHash('sha256').update(await readFile(path)).digest('hex')
  } catch {
    return undefined
  }
}

async function hashTree(root: string, dir = root, out = new Map<string, string>()): Promise<Map<string, string>> {
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await hashTree(root, full, out)
    else if (entry.isFile()) out.set(relative(root, full), (await hashFile(full)) ?? '')
  }

  return out
}

export interface WritebackResult {
  /** Files the command wrote that were not copied because the project's copy changed since the preview. */
  conflicts: string[]
  copied: string[]
}

/**
 * After a successful apply, copy back to the project what the command created or changed in the
 * snapshot (id sidecars, renames, `.loopress/` snapshots and baselines). A file the user edited in
 * the project since the preview is never overwritten: it is reported as a conflict.
 */
export async function writeBack(snapshotDir: string): Promise<WritebackResult> {
  const origin = origins.get(snapshotDir)
  const result: WritebackResult = {conflicts: [], copied: []}
  if (!origin) return result

  const now = await hashTree(snapshotDir)
  for (const [path, hash] of now) {
    if (origin.baseline.get(path) === hash) continue

    const target = join(origin.source, path)
    const current = await hashFile(target)
    const before = origin.baseline.get(path)
    // The project's copy must still be what the preview saw (or still absent, for a new file).
    if (current === hash) continue
    const copied = current === before && (await replaceFile(join(snapshotDir, path), target, before))
    ;(copied ? result.copied : result.conflicts).push(path)
  }

  await removeDeleted(origin, now, result)
  return result
}

// Copies aside, then checks the project's file again right before the rename: a command writing the
// same file meanwhile (its last-seen record) is a conflict, and an interruption leaves no partial file.
// ponytail: no lock, a write between that check and the rename still loses. Share a lock with the
// CLI if two concurrent runs ever show it.
async function replaceFile(from: string, target: string, expected: string | undefined): Promise<boolean> {
  await mkdir(dirname(target), {recursive: true})
  const temporary = `${target}.${process.pid}.tmp`
  try {
    await copyFile(from, temporary)
    if ((await hashFile(target)) !== expected) return false
    await rename(temporary, target)
    return true
  } finally {
    await rm(temporary, {force: true})
  }
}

// A file the command removed or renamed away: remove it from the project too, but only if the
// project's copy is still what the preview saw.
async function removeDeleted(origin: Origin, now: Map<string, string>, result: WritebackResult): Promise<void> {
  for (const [path, before] of origin.baseline) {
    if (now.has(path)) continue
    const target = join(origin.source, path)
    const current = await hashFile(target)
    if (current === undefined) continue
    // A conflict on a new file of the same folder may be this file's new name: deleting it would
    // leave the project with neither.
    const renameRefused = result.conflicts.some((conflict) => !origin.baseline.has(conflict) && dirname(conflict) === dirname(path))
    if (current !== before || renameRefused) {
      result.conflicts.push(path)
      continue
    }

    await rm(target, {force: true})
    result.copied.push(path)
  }
}
