import {readFile, writeFile} from 'node:fs/promises'
import {isDeepStrictEqual} from 'node:util'

// The tracked file as parsed, or undefined when it is missing or not JSON.
export async function readJsonIfAny(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

// A pull rewrites a tracked file only when its content changed: a file that already says what the
// site says (another key order, a one-line palette entry, `var:preset|...` references, an
// `revision` key) keeps its bytes, so a repo under Git shows no diff after a pull with nothing new.
// `same` decides what "says the same" means for a resource (defaults to deep equality).
export async function writeJsonFile(file: string, value: unknown, same: (existing: unknown) => boolean | Promise<boolean> = (existing) => isDeepStrictEqual(existing, value)): Promise<boolean> {
  const existing = await readJsonIfAny(file)
  if (existing !== undefined && (await same(existing))) return false
  await writeFile(file, JSON.stringify(value, null, 2) + '\n')
  return true
}

// A parsed JSON value as an object, `{}` for anything else.
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

// The indentation of a JSON file, two spaces when it is missing or on one line.
async function indentOf(file: string): Promise<string> {
  const text = await readFile(file, 'utf8').catch(() => '')
  return /^[{[]\r?\n([\t ]+)/u.exec(text)?.[1] ?? '  '
}

// What a pull writes to a tracked JSON file, same rule as writeJsonFile: the file's own bytes
// when it already says what the site says, the value as JSON otherwise, indented like the file.
export async function jsonFileContent(file: string, value: unknown, same: (existing: unknown) => boolean | Promise<boolean> = (existing) => isDeepStrictEqual(existing, value)): Promise<string | Uint8Array> {
  const existing = await readJsonIfAny(file)
  if (existing !== undefined && (await same(existing))) return readFile(file)
  return JSON.stringify(value, null, await indentOf(file)) + '\n'
}
