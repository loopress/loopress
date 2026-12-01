import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {dirname, resolve} from 'node:path'

export type LocalChanges = {dirty: string[]; status: 'clean' | 'dirty' | 'no-git'}

// The nearest ancestor of `path` that exists: a resource directory a first pull is about to create
// has no files to lose, but its parent is still where Git lives.
function existingAncestor(path: string): string {
  let current = resolve(path)
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return current
    current = parent
  }

  return current
}

// Uncommitted files (modified, staged or untracked) under `paths`, from `git status --porcelain`,
// so a pull can refuse to overwrite work Git cannot bring back. `no-git` when git is missing or
// the project is not in a repository: there is no undo to protect then.
export function findLocalChanges(paths: string[]): LocalChanges {
  const [first] = paths
  if (first === undefined) return {dirty: [], status: 'clean'}

  const cwd = existingAncestor(first)
  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- git is resolved from PATH like in every dev tool
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {cwd, stdio: 'ignore'})
  } catch {
    return {dirty: [], status: 'no-git'}
  }

  // eslint-disable-next-line sonarjs/no-os-command-from-path -- git is resolved from PATH like in every dev tool
  const stdout = execFileSync('git', ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...paths.map((path) => resolve(path))], {cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024})
  const dirty: string[] = []
  const entries = stdout.split('\0').filter(Boolean)
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry === undefined) continue
    dirty.push(entry.slice(3))
    // A rename lists its origin as a second entry.
    if (entry.startsWith('R') || entry.startsWith('C')) index++
  }

  return {dirty, status: dirty.length > 0 ? 'dirty' : 'clean'}
}
