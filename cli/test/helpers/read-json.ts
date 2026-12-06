import {readFileSync} from 'node:fs'
import {join} from 'node:path'

// Reads back a JSON file a command wrote: callers assert on the parsed shape, or cast it, in place.
export function readJson(...path: string[]): unknown {
  return JSON.parse(readFileSync(join(...path), 'utf8'))
}
