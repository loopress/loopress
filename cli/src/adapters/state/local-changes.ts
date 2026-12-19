import {spawnSync} from 'cross-spawn'
import {existsSync, statSync} from 'node:fs'
import {dirname, resolve} from 'node:path'

import {findExecutable} from '../files/executable.js'

// `dirty` is relative to `root`, the top of the Git work tree (absent outside Git).
export type LocalChanges = {dirty: string[]; root?: string; status: 'clean' | 'dirty' | 'no-git'}

// The nearest ancestor of `path` that exists: a resource directory a first pull is about to create
// has no files to lose, but its parent is still where Git lives.
function existingAncestor(path: string): string {
  let current = resolve(path)
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return current
    current = parent
  }

  // A file (`loopress.json`) cannot be a working directory: use the directory that holds it.
  return statSync(current).isDirectory() ? current : dirname(current)
}

// Uncommitted files (modified, staged or untracked) under `paths`, from `git status --porcelain`,
// so a pull can refuse to overwrite work Git cannot bring back. `no-git` when git is missing or
// the project is not in a repository: there is no undo to protect then.
export function findLocalChanges(paths: string[]): LocalChanges {
  const [first] = paths
  if (first === undefined) return {dirty: [], status: 'clean'}

  const git = findExecutable('git')
  if (git === undefined) return {dirty: [], status: 'no-git'}

  const cwd = existingAncestor(first)
  const inside = spawnSync(git, ['rev-parse', '--show-toplevel'], {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']})
  if (inside.status !== 0) return {dirty: [], status: 'no-git'}
  const root = inside.stdout.trim()

  const result = spawnSync(git, ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...paths.map((path) => resolve(path))], {cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024})
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`git status failed (exit code ${result.status})`)
  const {stdout} = result
  const dirty: string[] = []
  const entries = stdout.split('\0').filter(Boolean)
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry === undefined) continue
    dirty.push(entry.slice(3))
    // A rename lists its origin as a second entry.
    if (entry.startsWith('R') || entry.startsWith('C')) index++
  }

  return {dirty, root, status: dirty.length > 0 ? 'dirty' : 'clean'}
}
