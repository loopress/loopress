import {AsyncLocalStorage} from 'node:async_hooks'

import {isRecord} from '../utils/narrow.js'
import {stripTerminalControls} from '../utils/strip-terminal-controls.js'

// Where a command run as a step of another one (`lps push`, a rollback) also hands its warnings:
// the step is not in JSON mode itself, only the command that prints the JSON is.
export type WarningSink = (message: string) => void
const parentSink = new AsyncLocalStorage<WarningSink>()

// Read when a command is created: later, its own steps run under its own sink.
export function currentWarningSink(): undefined | WarningSink {
  return parentSink.getStore()
}

export async function withWarningSink<T>(sink: WarningSink, work: () => Promise<T>): Promise<T> {
  return parentSink.run(sink, work)
}

// A warning can quote the site (a menu item, an error message). Line breaks are kept.
export function cleanWarning(message: string): string {
  return message
    .split('\n')
    .map((line) => stripTerminalControls(line))
    .join('\n')
    .trim()
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

// `result` with the collected warnings under `warnings`. A command that already returns a list of
// strings there (hooks, routes) keeps it, followed by the ones it lacks. `rest`: the warnings the
// result cannot carry, because it is an array or its `warnings` has another shape.
export function addWarnings(result: unknown, collected: string[]): {json: unknown; rest: string[]} {
  if (collected.length === 0) return {json: result, rest: []}
  if (!isRecord(result) || Array.isArray(result)) return {json: result, rest: collected}
  const own = result.warnings ?? []
  if (!isStringArray(own)) return {json: result, rest: collected}
  const known = new Set(own.map((warning) => cleanWarning(warning)))
  return {json: {...result, warnings: [...own, ...collected.filter((warning) => !known.has(warning))]}, rest: []}
}

// One line per warning, the form @loopress/mcp reads back (mcp/src/lib/run-lps.ts).
export function warningLine(warning: string): string {
  const line = warning.split('\n').map((part) => part.trim()).join(' ')
  return `Warning: ${line}\n`
}
