import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {z} from 'zod'

import type {ResourceDirKind} from './resource-dirs.js'

import {errorMessage, isRecord} from '../../utils/narrow.js'
import {readdirTolerant} from './readdir-tolerant.js'

// The checks `lps validate` (validate-local.ts) and a resource's own validator
// (resources/<id>/validate.ts) share. Here, not in validate-local.ts, so a resource's validator
// does not import the module that dispatches to it.

export type Problem = {file: string; message: string}

// A resource's part of `lps validate`: checks the files in `dir`, pushes what is wrong to
// `problems`, returns how many files it checked. `dirOf` resolves another directory it also owns
// (template reads the parts with the templates). `warnings`: worth a look, but push-ready.
export type ResourceValidator = (dir: string, problems: Problem[], dirOf: (kind: ResourceDirKind) => string, warnings?: Problem[]) => Promise<number>

// The same for a resource kept in loopress.json (`localConfig`) or in root files under `cwd`.
export type ConfigValidator = (localConfig: Record<string, unknown>, problems: Problem[], cwd: string) => Promise<number>

export const JSON_OBJECT = z.record(z.string(), z.unknown())

// Recursive: ACF keeps one subdirectory per object type (acf/field-groups/*.json); a
// top-level-only scan silently never checked those. `shape` runs on files that are JSON objects and
// throws to report a resource-specific problem.
export async function checkJsonDir(dir: string, problems: Problem[], shape?: (raw: string, filePath: string) => unknown): Promise<number> {
  const entries = await readdirTolerant(dir, {recursive: true, withFileTypes: true})
  // parentPath, not dir: see checkPhpDir in validate-local.ts.
  const filePaths = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json')).map((entry) => join(entry.parentPath, entry.name))
  const files = await Promise.all(filePaths.map(async (filePath) => ({filePath, raw: await readFile(filePath, 'utf8')})))

  for (const {filePath, raw} of files) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      problems.push({file: filePath, message: `not valid JSON: ${errorMessage(error)}`})
      continue
    }

    if (!JSON_OBJECT.safeParse(parsed).success) {
      problems.push({file: filePath, message: 'expected a JSON object'})
      continue
    }

    try {
      shape?.(raw, filePath)
    } catch (error) {
      problems.push({file: filePath, message: errorMessage(error)})
    }
  }

  return files.length
}

// `checkJsonDir` already ruled out a file that is not a JSON object.
export function fileProblem(check: (data: Record<string, unknown>) => null | string, raw: string): null | string {
  const data: unknown = JSON.parse(raw)
  return isRecord(data) ? check(data) : null
}
