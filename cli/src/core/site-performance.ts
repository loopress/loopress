// The reading of `GET loopress/v1/performance`: the site's paths turned into the repo's, visitors'
// text made safe to print, and the terminal tables. No I/O.

import {posix} from 'node:path'

import {isRecord} from '../utils/narrow.js'
import {stripTerminalControls} from '../utils/strip-terminal-controls.js'

// Rows per table in the terminal, `--json` has all the site sends.
const TERMINAL_ROWS = 5

type Period = null | {from: number; to: number}

export type Totals = {
  count: number
  failed: number
  interrupted: number
  key: string
  maxMs: number
  queries: number
  slow: number
  totalMs: number
}

export type CodeTotals = Totals & {file: null | string; line: null | number}

export type PerformanceTables = {
  code: CodeTotals[]
  endpoints: Totals[]
  errors: Array<{count: number; file: string; label: null | string; last: null | number; line: null | number; type: string}>
  hosts: Array<{calls: number; host: string; ms: number}>
  queries: Array<{caller: null | string; count: number; endpoint: string; ms: number; query: string; requests: number; timed: number}>
  traffic: Array<{estimated: number; estimatedQueries: number; key: string; medianMs: number; queries: number; queryShare: number; sampled: number}>
}

export type PerformanceResponse = PerformanceTables & {
  hidden: number
  now: number
  periods: {sampled: Period; slow: Period}
  profiling: boolean
  sampleRate: number
  // Seconds, as the site counted it from what was asked.
  since: null | number
  threshold: 'off' | number
}

// The folders of the site's wp-content/loopress/ and where the project keeps them.
export type RepoDirs = {blocks: string; hooks: string; routes: string}

const SITE_DIRS: Record<string, keyof RepoDirs> = {api: 'routes', blocks: 'blocks', hooks: 'hooks'}

// A path relative to wp-content/loopress/. Another one (`plugin woocommerce`) is left as it is.
export function repoPath(file: string, dirs: RepoDirs): string {
  const [first = '', ...rest] = file.split('/')
  const kind = Object.hasOwn(SITE_DIRS, first) ? SITE_DIRS[first] : undefined
  return kind === undefined || rest.length === 0 ? file : posix.join(dirs[kind], ...rest)
}

// `filter cart.php::total` names the hook's file.
function repoLabel(label: string, dirs: RepoDirs): string {
  const [type = '', ...rest] = label.split(' ')
  const [file = '', ...method] = rest.join(' ').split('::')
  if (!['action', 'cron', 'filter'].includes(type) || !file.endsWith('.php') || method.length === 0) return label
  const path = repoPath(posix.join('hooks', file), dirs)
  return [`${type} ${path}`, ...method].join('::')
}

// Visitors' text (URLs) is in there: nothing in it may drive the terminal.
function clean(value: unknown): unknown {
  if (typeof value === 'string') return stripTerminalControls(value)
  if (Array.isArray(value)) return value.map((item: unknown) => clean(item))
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)]))
}

function isTables(value: unknown): value is PerformanceTables {
  return isRecord(value) && ['code', 'endpoints', 'errors', 'hosts', 'queries', 'traffic'].every((key) => Array.isArray(value[key]))
}

export function repoTables(response: PerformanceTables, dirs: RepoDirs): PerformanceTables {
  const tables = clean(response)
  if (!isTables(tables)) throw new Error('Unexpected answer from the site.')
  return {
    code: tables.code.map((row) => ({...row, file: row.file === null ? null : repoPath(row.file, dirs), key: repoLabel(row.key, dirs)})),
    endpoints: tables.endpoints,
    errors: tables.errors.map(({count, file, label, last, line, type}) => ({count, file: repoPath(file, dirs), label: label === null ? null : repoLabel(label, dirs), last, line, type})),
    hosts: tables.hosts,
    // A closure in the backtrace is named after its file.
    queries: tables.queries.map(({caller, count, endpoint, ms, query, requests, timed}) => ({
      caller: caller === null ? null : caller.replaceAll(/loopress\/((?:api|hooks|blocks)\/[^\s:}]+)/gu, (_, file: string) => repoPath(file, dirs)),
      count,
      endpoint,
      ms,
      query,
      requests,
      timed,
    })),
    traffic: tables.traffic,
  }
}

const iso = (ms: number): string => new Date(ms).toISOString()

export function periodText(period: Period): string {
  return period === null ? 'none' : `${iso(period.from)} to ${iso(period.to)}`
}

function table<T>(title: string, rows: T[], line: (row: T) => string): string[] {
  if (rows.length === 0) return []
  return ['', title, ...rows.slice(0, TERMINAL_ROWS).map((row) => `  ${line(row)}`)]
}

function totalsLine(row: Totals): string {
  const average = (value: number): number => Math.round(value / row.count)
  const marks = (['slow', 'failed', 'interrupted'] as const).filter((mark) => row[mark] > 0).map((mark) => `${mark} ${row[mark]}`)
  const suffix = marks.length > 0 ? ` (${marks.join(', ')})` : ''
  return `${row.key}: ${row.count} logged, avg ${average(row.totalMs)} ms, max ${Math.round(row.maxMs)} ms, ${average(row.queries)} queries${suffix}`
}

const position = (file: string, line: null | number): string => (line === null ? file : `${file}:${line}`)

export function performanceLines(tables: PerformanceTables, periods: PerformanceResponse['periods']): string[] {
  return [
    `Slow and failed requests: ${periodText(periods.slow)}`,
    ...table('Endpoints, most time first', tables.endpoints, totalsLine),
    ...table('Loopress code, most time first (its own time and queries)', tables.code, (row) => {
      const where = row.file === null ? '' : '\n    ' + position(row.file, row.line)
      return totalsLine(row) + where
    }),
    ...table('SQL queries run several times in one request', tables.queries, (row) => {
      const timed = row.timed > 0 ? `, ${(row.ms / row.timed).toFixed(1)} ms each` : ''
      const caller = row.caller === null ? '' : `\n    ${row.caller}`
      return `${(row.count / row.requests).toFixed(1)} per request${timed}, ${row.endpoint}\n    ${row.query}${caller}`
    }),
    ...table(
      `Traffic, estimated from a sample: ${periodText(periods.sampled)}`,
      tables.traffic,
      (row) => `${row.key}: about ${row.estimated} requests and ${row.estimatedQueries} queries (${Math.round(row.queryShare * 100)}%), median ${Math.round(row.medianMs)} ms, ${row.sampled} sampled`,
    ),
    ...table('Outgoing HTTP calls', tables.hosts, (row) => `${row.host}: ${row.calls} calls, ${Math.round(row.ms / Math.max(1, row.calls))} ms each`),
    ...table('Errors, most recent first', tables.errors, (row) => {
      const label = row.label === null ? '' : ' (' + row.label + ')'
      return `${row.type} in ${position(row.file, row.line)}${label}, at least ${row.count}`
    }),
  ]
}
