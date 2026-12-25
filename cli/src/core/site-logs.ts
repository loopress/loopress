// The reading of `GET loopress/v1/logs` lines: dating, grouping and filtering. No I/O.

// One dated line and the undated lines under it (a stack trace).
export type LogEntry = {at: number | undefined; lines: string[]}

// `[25-Dec-2026 10:00:00 UTC]`, PHP's error log, the zone being any name date() prints.
const PHP_DATE = /^\[(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}:\d{2}:\d{2})(?: ([^\]]+))?\]/u
// The profile logs are one JSON object per line.
const JSON_DATE = /^\{(?:[^{}]*?,)?"time":"([^"]+)"/u
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const UNITS: Record<string, number> = {d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000}

// How far `zone` is ahead of UTC at this instant. 0 for a zone Intl does not know.
function zoneOffset(utc: number, zone: string): number {
  try {
    const format = new Intl.DateTimeFormat('en-US', {day: 'numeric', hour: 'numeric', hourCycle: 'h23', minute: 'numeric', month: 'numeric', second: 'numeric', timeZone: zone, year: 'numeric'})
    const parts = new Map(format.formatToParts(utc).map(({type, value}) => [type as string, Number(value)]))
    const part = (name: string): number => parts.get(name) ?? 0
    return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - utc
  } catch {
    return 0
  }
}

function phpDate(line: string): number | undefined {
  const match = PHP_DATE.exec(line)
  if (!match) return undefined
  const [, day = '', month = '', year = '', time = '', zone = 'UTC'] = match
  const index = MONTHS.indexOf(month.toLowerCase())
  if (index === -1) return undefined
  const [hour = 0, minute = 0, second = 0] = time.split(':').map(Number)
  const utc = Date.UTC(Number(year), index, Number(day), hour, minute, second)
  if (zone === 'UTC') return utc
  // The offset at the instant first guessed, not at `utc`: the clocks can change in between.
  return utc - zoneOffset(utc - zoneOffset(utc, zone), zone)
}

export function lineDate(line: string): number | undefined {
  const at = phpDate(line) ?? Date.parse(JSON_DATE.exec(line)?.[1] ?? '')
  return Number.isNaN(at) ? undefined : at
}

export function groupEntries(lines: readonly string[]): LogEntry[] {
  const entries: LogEntry[] = []
  for (const line of lines) {
    const at = lineDate(line)
    const last = entries.at(-1)
    if (at === undefined && last) last.lines.push(line)
    else entries.push({at, lines: [line]})
  }

  return entries
}

export type Since = {at: number; kind: 'date';} | {kind: 'duration'; ms: number} | {kind: 'push'}

const DAY = /^\d{4}-\d{2}-\d{2}$/u
const TIME = /^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?=Z$|[+-]|$)/u

// Date.parse rolls a day the month does not have into the next one: 2026-02-30 into March 2.
function isCalendarDay(day: string): boolean {
  const at = Date.parse(`${day}T00:00Z`)
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(day)
}

// A date without an offset is read as UTC, the zone the site logs in.
function parseDate(value: string): number {
  const [day = '', rest, ...others] = value.split(/[T ]/u)
  if (!DAY.test(day) || others.length > 0 || !isCalendarDay(day)) return NaN
  if (rest === undefined) return Date.parse(`${day}T00:00Z`)
  const time = TIME.exec(rest)?.[0]
  if (time === undefined) return NaN
  return Date.parse(`${day}T${time}${rest.slice(time.length) || 'Z'}`)
}

export function parseSince(value: string): Since {
  if (value === 'push') return {kind: 'push'}
  const duration = /^(\d+)([smhd])$/u.exec(value)
  if (duration) return {kind: 'duration', ms: Number(duration[1]) * (UNITS[duration[2] ?? ''] ?? 0)}

  const at = parseDate(value)
  if (!Number.isNaN(at)) return {at, kind: 'date'}

  throw new Error(`Invalid --since "${value}": give a duration (30s, 10m, 2h, 7d), a date (2026-01-31 or 2026-01-31T14:00:00Z) or "push".`)
}

export type LogSelection = {
  // The date of the first dated line received, before any filter.
  firstAt: number | undefined
  lines: string[]
  // Matching lines, before the cut at `limit`.
  total: number
}

// Oldest first, the last `limit` lines of the matching entries, as `tail` does.
export function selectLines(received: readonly string[], {grep, limit, since}: {grep?: string | undefined; limit: number; since?: number | undefined}): LogSelection {
  const entries = groupEntries(received)
  const needle = grep?.toLowerCase()
  const lines = entries
    .filter(({at}) => since === undefined || (at !== undefined && at >= since))
    .filter((entry) => needle === undefined || entry.lines.some((line) => line.toLowerCase().includes(needle)))
    .flatMap((entry) => entry.lines)

  return {firstAt: entries.find(({at}) => at !== undefined)?.at, lines: lines.slice(-limit), total: lines.length}
}
