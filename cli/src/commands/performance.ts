import {Flags} from '@oclif/core'
import {sep} from 'node:path'

import {resolveResourceDir, type ResourceDirKind} from '../adapters/files/resource-dirs.js'
import {isFirewallBlock, isForbiddenError, isNotFoundError} from '../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../core/base.js'
import {parseSince, type Since} from '../core/site-logs.js'
import {performanceLines, type PerformanceResponse, type PerformanceTables, repoTables} from '../core/site-performance.js'
import {errorMessage} from '../utils/narrow.js'

export type PerformanceResult = PerformanceTables & {
  environment: string
  // Loopress's own requests, left out of the tables.
  hidden: number
  // What the tables alone don't say: what is estimated, not seen, or to do next.
  notes: string[]
  periods: PerformanceResponse['periods']
  profiling: boolean
  since?: string | undefined
}

const NOT_SEEN =
  'Only requests that reach PHP are counted, not pages served from a cache, and only the code Loopress runs is named, not other plugins, the theme or snippets.'

function performanceNotes(response: PerformanceResponse, environment: string): string[] {
  const {profiling, sampleRate, threshold} = response
  const notes: string[] = []
  if (!profiling) notes.push(`Request profiling is off on ${environment}, no new request is logged. Turn it on in wp-admin, Loopress > Settings.`)
  if (response.endpoints.length === 0 && response.traffic.length === 0 && response.errors.length === 0) {
    notes.push(`No data for this request: nothing is known about the performance of ${environment}.${profiling ? ' Send requests to the site, then run this again.' : ''}`)
  }

  if (profiling) {
    notes.push(`A request is logged when it fails or takes ${threshold} ms or more, or when sampled (${Math.round(sampleRate * 100)}% of requests now). Traffic counts are estimates.`)
  }

  notes.push(NOT_SEEN)
  return notes
}

export default class Performance extends LoopressCommand {
  static override aliases = ['perf']

  static override description =
    "Show what costs the most on the site: endpoints, Loopress code, repeated SQL queries, outgoing calls and errors, from the profile logs (Loopress Full, administrator). Read only."

  static override enableJsonFlag = true

  static override examples = ['$ lps performance', '$ lps performance --since push', '$ lps perf --since 24h --endpoint /loopress-api/v1/catalog', '$ lps performance --json --env staging']

  static override flags = {
    endpoint: Flags.string({description: 'Keep the requests whose endpoint holds this text, case ignored'}),
    since: Flags.string({description: 'Only requests since a duration (10m, 24h, 7d), a date (UTC without an offset) or "push", the last push recorded on the site'}),
  }

  // A rotation revokes and creates a password: this command only reads.
  protected override async maybeAutoRotate(): Promise<void> {
    // Nothing to do.
  }

  async run(): Promise<PerformanceResult> {
    const {flags} = await this.parse(Performance)
    let since: Since | undefined
    try {
      since = flags.since === undefined ? undefined : parseSince(flags.since)
    } catch (error) {
      this.error(errorMessage(error))
    }

    const response = await this.read(since, flags.endpoint)
    const environment = this.siteConfig.name
    // Repo paths are written with `/`, on Windows too.
    const dir = (kind: ResourceDirKind): string => resolveResourceDir(kind, this.localConfig).split(sep).join('/')
    const dirs = {blocks: dir('block'), hooks: dir('hook'), routes: dir('route')}
    const tables = repoTables(response, dirs)
    const notes = performanceNotes(response, environment)
    const from = response.since === null ? undefined : new Date(response.since * 1000).toISOString()

    if (!this.jsonEnabled()) {
      for (const line of performanceLines(tables, response.periods)) this.log(line)
      for (const note of notes) this.logToStderr(note)
    }

    return {environment, ...tables, hidden: response.hidden, notes, periods: response.periods, profiling: response.profiling, since: from}
  }

  private async read(since: Since | undefined, endpoint: string | undefined): Promise<PerformanceResponse> {
    const {name} = this.siteConfig
    const {edition} = await this.capabilities()
    if (edition === 'light') this.error(`Not supported by ${name}: performance needs Loopress Full. Install Loopress Full.`)

    const query = new URLSearchParams()
    if (since) query.set('since', await this.sinceParameter(since))
    if (endpoint) query.set('endpoint', endpoint)
    const search = query.size > 0 ? `?${query.toString()}` : ''

    try {
      return await this.wp.get<PerformanceResponse>(`loopress/v1/performance${search}`)
    } catch (error) {
      if (isNotFoundError(error)) this.error(`The Loopress plugin on ${name} is too old for \`lps performance\`. Update it, then try again.`)
      if (isForbiddenError(error) && !isFirewallBlock(error)) {
        this.error(`${name} refused the performance data: the Application Password's user must be an administrator (a network administrator on a multisite).`)
      }

      throw error
    }
  }

  // Seconds, as the plugin takes it. A duration is sent as an age, counted from the site's clock.
  private async sinceParameter(since: Since): Promise<string> {
    if (since.kind === 'duration') return `${Math.floor(since.ms / 1000)}s`
    if (since.kind === 'date') return String(Math.max(0, Math.floor(since.at / 1000)))

    const {entries} = await this.wp.get<{entries: Array<{at: string}>}>('loopress/v1/pushes')
    const at = Date.parse(entries[0]?.at ?? '')
    if (Number.isNaN(at)) this.error(`No push is recorded on ${this.siteConfig.name}. Give --since a duration or a date.`)
    return String(Math.floor(at / 1000))
  }
}
