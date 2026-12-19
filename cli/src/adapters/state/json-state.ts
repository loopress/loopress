import {isRecord} from '../../utils/narrow.js'

// Helpers the resource-state providers share to read a JSON file and drop its volatile keys.

export function readJson(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed) || Array.isArray(parsed)) {
    throw new Error('not a JSON object')
  }

  return parsed
}

// Removes top-level keys that the server rewrites without the tracked configuration itself
// changing (save timestamps, hit counters), so a `diff` between two independently-configured
// environments reports real differences only. Top-level only: a nested user field that happens
// to share a name is never touched.
export function omit(object: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)))
}
