// What `lps measure` sends and reads: the route it accepts, the Server-Timing header the plugin
// adds for administrators, and the sums over several requests.

// The header holds this many pieces of code at most (Profiler::MAX_TIMING_LABELS in the plugin).
const MAX_CODE_ENTRIES = 10

// A URL parser drops tabs and line breaks, and reads `\` as `/`.
const FORBIDDEN_IN_ROUTE = /[\s\\#\p{Cc}]/u

export type CodeTiming = {calls: number; dbMs?: number; label: string; queries: number; selfMs: number; totalMs: number}

export type ServerTiming = {code: CodeTiming[]; dbMs?: number; ms: number; queries: number}

export type MeasureRun = {ms: number; status: number; timing?: ServerTiming | undefined}

export type MeasureSummary = {
  // `requests`: how many measured requests reported this piece, its figures are their medians.
  code: Array<CodeTiming & {requests: number}>
  codeListFull: boolean
  dbMs?: number
  // Of the measured requests: the first one is left out when there are others.
  measured: number
  medianMs: number
  queries?: {max: number; median: number; min: number}
  slowestMs: number
  // "server" is the site's own time, "client" what the CLI saw, network included.
  source: 'client' | 'server'
}

// The route is not quoted: it can hold a private value, and this goes to a crash report.
function refuse(reason: string): never {
  throw new Error(`Cannot measure this route: ${reason}. Give a REST route of the site, such as /loopress-api/v1/catalog.`)
}

// The route as a path under /wp-json/, without its leading slash. Only a GET of this site's REST
// API can come out: the Application Password goes with it.
export function restPath(route: string): string {
  if (!route.startsWith('/') || route.startsWith('//')) refuse('it is not a path, a full URL is refused')
  if (FORBIDDEN_IN_ROUTE.test(route)) refuse(String.raw`it holds a space, a control character, "\" or "#"`)

  const [path = '', ...query] = route.split('?')
  const segments = new Set(path.split('/').flatMap((segment) => {
    try {
      return decodeURIComponent(segment).split(/[/\\]/u)
    } catch {
      return refuse('it is not a valid URL path')
    }
  }))
  if (segments.has('..') || segments.has('.')) refuse('"." and ".." are refused')

  // WordPress runs `GET ?_method=DELETE` as a DELETE. PHP reads ".method" or " _method" as `_method` too.
  // Its `arg_separator.input` can also hold ";".
  for (const key of new URLSearchParams(query.join('?').replaceAll(';', '&')).keys()) {
    const read = key.replace(/^ +/u, '').split(/[\0[]/u, 1)[0]?.replaceAll(/[ .]/gu, '_')
    if (read === '_method') refuse('"_method" would turn the GET into another request')
  }

  const rest = route.replace(/^\/wp-json(?=\/|\?|$)/u, '').replace(/^\//u, '')
  // Without its leading slash, `/https://host/x` is a full URL, and `/wp-json//host/x` names a host.
  if (/^(?:\/|[a-z][\w+.-]*:)/iu.test(rest)) refuse('it names another address')
  return rest
}

// Loopress writes no space around `;` and `=`.
const ENTRY = /([\w!#$%&'*+.^`|~-]+)((?:;\w+=(?:"[^"]*"|[^;,"]*))*)/gu
const REQUEST_DESC = /^request, (\d+) queries/u
const CODE_DESC = /^(.*) x(\d+) total ([\d.]+)ms self ([\d.]+)ms (\d+) own queries(?: db ([\d.]+)ms)?$/u

// Undefined when the header is not Loopress's: none, or only what a proxy or a CDN adds.
export function parseServerTiming(header: string | undefined): ServerTiming | undefined {
  let request: undefined | {ms: number; queries: number}
  let dbMs: number | undefined
  const code: CodeTiming[] = []

  for (const [, name, params = ''] of (header ?? '').matchAll(ENTRY)) {
    const ms = Number(/;\s*dur=([\d.]+)/u.exec(params)?.[1])
    const desc = /;\s*desc="([^"]*)"/u.exec(params)?.[1] ?? ''
    const total = REQUEST_DESC.exec(desc)
    const piece = CODE_DESC.exec(desc)
    if (name === 'wp' && total) request = {ms, queries: Number(total[1])}
    else if (name === 'db' && desc === '') dbMs = ms
    else if (piece) {
      const [, label = '', calls, totalMs, selfMs, queries, db] = piece
      code.push({
        calls: Number(calls),
        ...(db !== undefined && {dbMs: Number(db)}),
        label: label.replaceAll(/\p{Cc}/gu, ''),
        queries: Number(queries),
        selfMs: Number(selfMs),
        totalMs: Number(totalMs),
      })
    }
  }

  return request && {...request, code, ...(dbMs !== undefined && {dbMs})}
}

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const upper = sorted[middle] ?? 0
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2
}

// The requests the figures come from: the failed one alone, else all but the first (cold cache).
export function measuredRuns(runs: MeasureRun[]): MeasureRun[] {
  const failed = runs.find((run) => !isSuccess(run.status))
  if (failed) return [failed]
  return runs.length > 1 ? runs.slice(1) : runs
}

export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300
}

export function summarize(runs: MeasureRun[]): MeasureSummary {
  const measured = measuredRuns(runs)
  const timings = measured.flatMap((run) => (run.timing ? [run.timing] : []))
  const source = timings.length === measured.length ? 'server' : 'client'
  const times = source === 'server' ? timings.map((timing) => timing.ms) : measured.map((run) => run.ms)
  const queries = timings.map((timing) => timing.queries)
  const dbTimes = timings.flatMap((timing) => (timing.dbMs === undefined ? [] : [timing.dbMs]))

  const labels = [...new Set(timings.flatMap((timing) => timing.code.map((piece) => piece.label)))]
  const code = labels
    .map((label) => {
      const pieces = timings.flatMap((timing) => timing.code.filter((piece) => piece.label === label))
      const of = (pick: (piece: CodeTiming) => number): number => median(pieces.map((piece) => pick(piece)))
      return {
        calls: of((piece) => piece.calls),
        ...(pieces.every((piece) => piece.dbMs !== undefined) && {dbMs: of((piece) => piece.dbMs ?? 0)}),
        label,
        requests: pieces.length,
        queries: of((piece) => piece.queries),
        selfMs: of((piece) => piece.selfMs),
        totalMs: of((piece) => piece.totalMs),
      }
    })
    .toSorted((a, b) => b.selfMs - a.selfMs)

  return {
    code,
    codeListFull: timings.some((timing) => timing.code.length >= MAX_CODE_ENTRIES),
    ...(dbTimes.length > 0 && {dbMs: median(dbTimes)}),
    measured: measured.length,
    medianMs: median(times),
    ...(queries.length > 0 && {queries: {max: Math.max(...queries), median: median(queries), min: Math.min(...queries)}}),
    slowestMs: Math.max(...times),
    source,
  }
}
