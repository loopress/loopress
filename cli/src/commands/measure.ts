import {Args, Flags} from '@oclif/core'

import {LoopressCommand} from '../core/base.js'
import {isSuccess, type MeasureRun, type MeasureSummary, parseServerTiming, restPath, summarize} from '../core/measure.js'
import {pluralize} from '../utils/pluralize.js'

export type MeasureResult = {
  environment: string
  first?: MeasureRun | undefined
  location?: string | undefined
  ok: boolean
  route: string
  runs: MeasureRun[]
  summary: MeasureSummary
  url: string
}

const formatMs = (value: number): string => `${Math.round(value * 10) / 10} ms`

function statusLine({location, ok, runs}: MeasureResult): string {
  const status = runs.at(-1)?.status ?? 0
  if (ok) return `Status ${status}, ${pluralize(runs.length, 'request')}`
  if (status < 300 || status >= 400) return `✗ Status ${status} on request ${runs.length}, stopped there`
  const target = location ? ` to ${location}` : ''
  return `✗ Status ${status}: redirect${target}, not followed`
}

function figures({first, summary}: MeasureResult): string[] {
  const lines: string[] = []
  const {queries} = summary
  if (queries) {
    const range = queries.min === queries.max ? '' : ` (${queries.min} to ${queries.max})`
    lines.push(`SQL queries  ${queries.median}${range}   the figure to compare, times move from one run to the next`)
  }

  const of = summary.source === 'server' ? 'time on the site' : 'time seen by the CLI, network included'
  lines.push(`Median       ${formatMs(summary.medianMs)}   ${of}, ${pluralize(summary.measured, 'request')}`, `Slowest      ${formatMs(summary.slowestMs)}`)
  if (summary.dbMs !== undefined) lines.push(`SQL time     ${formatMs(summary.dbMs)}`)
  if (first) {
    const time = summary.source === 'server' && first.timing ? first.timing.ms : first.ms
    const count = first.timing ? `, ${first.timing.queries} queries` : ''
    lines.push(`First        ${formatMs(time)}${count}   cold cache, not in the median`)
  }

  return lines
}

function codeLines({code, codeListFull, measured, queries, source}: MeasureSummary): string[] {
  if (source === 'client' && !queries) {
    return ['', 'No Server-Timing header from Loopress, so no query count: the plugin is missing or outdated, the user is not an administrator, or a proxy removes the header.']
  }

  const partial = source === 'client' ? ['', 'Some answers had no Server-Timing header from Loopress: the query counts and code come from the others only.'] : []
  if (code.length === 0) return partial
  const pieces = code.map((piece) => {
    const db = piece.dbMs === undefined ? '' : `, SQL ${formatMs(piece.dbMs)}`
    const seen = piece.requests < measured ? ` (in ${piece.requests} of ${measured} requests)` : ''
    return `  ${piece.label}${seen}  x${piece.calls}  total ${formatMs(piece.totalMs)}, self ${formatMs(piece.selfMs)}, ${piece.queries} own queries${db}`
  })
  const full = codeListFull ? ['  The header holds the 10 costliest pieces of code only: there may be more.'] : []
  return [...partial, '', 'Code run by Loopress (medians):', ...pieces, ...full]
}

function report(result: MeasureResult): string[] {
  return [
    `GET /wp-json${result.route} on ${result.environment}, with the account of the Application Password: a visitor can get another answer, or a cached one.`,
    '',
    statusLine(result),
    ...figures(result),
    ...codeLines(result.summary),
  ]
}

export default class Measure extends LoopressCommand {
  static override args = {
    route: Args.string({description: 'REST route of the site, under /wp-json', required: true}),
  }

  static override description = 'Time a REST route now: GET requests sent with the Application Password'
  static override enableJsonFlag = true
  static override examples = ['$ lps measure /loopress-api/v1/catalog', '$ lps measure /wp/v2/posts?per_page=50 --count 10 --env staging']

  static override flags = {
    count: Flags.integer({default: 5, description: 'Requests to send, one after the other', max: 20, min: 1}),
  }

  // A rotation revokes and creates a password: this command only reads.
  protected override async maybeAutoRotate(): Promise<void> {
    // Nothing to do.
  }

  async run(): Promise<MeasureResult> {
    const {args, flags} = await this.parse(Measure)
    const {name, url} = this.siteConfig
    const path = restPath(args.route)

    const {location, runs} = await this.send(path, flags.count)
    const ok = runs.every((run) => isSuccess(run.status))
    const summary = summarize(runs)
    const first = ok && runs.length > 1 ? runs[0] : undefined
    const result = {environment: name, first, location, ok, route: `/${path}`, runs, summary, url}
    if (!this.jsonEnabled()) for (const line of report(result)) this.log(line)
    if (!ok) process.exitCode = 1

    return result
  }

  // Stops at the first answer that is not a 2xx: repeating it measures nothing, and repeating a
  // refused password can lock the account out.
  private async send(path: string, left: number, runs: MeasureRun[] = []): Promise<{location?: string | undefined; runs: MeasureRun[]}> {
    const {location, ms, serverTiming, status} = await this.wp.probe(path)
    const done = [...runs, {ms: Math.round(ms * 10) / 10, status, timing: parseServerTiming(serverTiming)}]
    return left > 1 && isSuccess(status) ? this.send(path, left - 1, done) : {location, runs: done}
  }
}
