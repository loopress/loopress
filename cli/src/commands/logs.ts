import {Flags} from '@oclif/core'

import {isFirewallBlock, isForbiddenError, isNotFoundError} from '../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../core/base.js'
import {type LogSelection, parseSince, selectLines, type Since} from '../core/site-logs.js'
import {errorMessage} from '../utils/narrow.js'
import {pluralize} from '../utils/pluralize.js'
import {stripTerminalControls} from '../utils/strip-terminal-controls.js'

const SOURCES = ['php', 'debug', 'profile', 'sample'] as const

type LogsResponse = {
  // The source listing wp-content/debug.log, whatever path the site reaches that file by.
  debugLogSource?: null | string
  lines: string[]
  // The site's clock, in seconds.
  now: number
  source: null | string
  sources: Array<{id: string; path: string; size: number}>
}

export type LogsResult = {
  environment: string
  lines: string[]
  // What the lines alone don't say: no readable log, a period not covered, lines left out.
  notes: string[]
  since?: string | undefined
  source: null | string
  sources: string[]
}

// The part of the end of a file the plugin reads (LogsController::TAIL_BYTES).
const TAIL_BYTES = 512 * 1024

// Without a PHP log the plugin answers with whatever it has, the profile log for one: its silence
// about errors would mean nothing. It lists a file once: with WP_DEBUG_LOG on, debug.log is `php`.
function isWanted(source: string, asked: string | undefined, {debugLogSource}: LogsResponse): boolean {
  if (source === asked) return true
  if (asked === undefined) return source === 'php' || source === 'debug'
  return asked === 'debug' && source === debugLogSource
}

function noLogNote(environment: string, asked: string | undefined, sources: string[]): string {
  const readable = sources.map((id) => `--source ${id}`).join(', ')
  const others = sources.length > 0 ? ` Readable: ${readable}.` : ''
  const fix = asked === 'profile' || asked === 'sample'
    ? 'Turn profiling on in Loopress > Performance, then send requests to the site.'
    : 'To get one, set WP_DEBUG and WP_DEBUG_LOG to true in wp-config.php.'
  return `No readable ${asked ?? 'PHP'} log on ${environment}, so nothing is known about its errors. ${fix}${others}`
}

// What the period asked for is not covered by.
function periodNote(firstAt: number | undefined, {cut, from, received}: {cut: boolean; from: number; received: number}): string | undefined {
  if (firstAt === undefined) return received > 0 ? 'No line of this log is dated, so --since cannot filter it. Run again without it.' : undefined
  if (from >= firstAt) return undefined
  const why = cut ? ' (only the last 512 KB of the file are read)' : ''
  return `The lines read start at ${new Date(firstAt).toISOString()}${why}: nothing is known between ${new Date(from).toISOString()} and then.`
}

function selectionNotes(selection: LogSelection, {cut, filtered, from, received}: {cut: boolean; filtered: boolean; from: number | undefined; received: number}): string[] {
  const notes: string[] = []
  const period = from === undefined ? undefined : periodNote(selection.firstAt, {cut, from, received})
  if (period) notes.push(period)
  if (selection.total > selection.lines.length) {
    const matching = pluralize(selection.total, 'matching line')
    notes.push(`Showing the last ${selection.lines.length} of ${matching}, see --lines.`)
  }

  if (selection.total === 0) notes.push(filtered ? 'No matching line in what was read.' : 'The log is empty.')
  return notes
}

export default class Logs extends LoopressCommand {
  static override description =
    'Read the end of the site\'s PHP log files (Loopress Full, administrator). The plugin removes secrets, emails and IP addresses; other personal data can remain, so prefer a local or staging site.'

  static override enableJsonFlag = true

  static override examples = ['$ lps logs', '$ lps logs --since push', '$ lps logs --since 10m --grep Fatal', '$ lps logs --source debug --lines 500 --env staging']

  static override flags = {
    grep: Flags.string({description: 'Keep the entries holding this text, case ignored'}),
    lines: Flags.integer({default: 100, description: 'Lines to show at most, the last ones', min: 1}),
    since: Flags.string({description: 'Only entries since a duration (10m, 2h, 7d), a date (UTC without an offset) or "push", the last push recorded on the site'}),
    source: Flags.string({description: 'Log to read (default: the PHP log)', options: [...SOURCES]}),
  }

  // A rotation revokes and creates a password: this command only reads.
  protected override async maybeAutoRotate(): Promise<void> {
    // Nothing to do.
  }

  async run(): Promise<LogsResult> {
    const {flags} = await this.parse(Logs)
    let since: Since | undefined
    try {
      since = flags.since === undefined ? undefined : parseSince(flags.since)
    } catch (error) {
      this.error(errorMessage(error))
    }

    const response = await this.read(flags.source)
    const environment = this.siteConfig.name
    const sources = response.sources.map(({id}) => id)
    const {source} = response
    if (source === null || !isWanted(source, flags.source, response)) {
      return this.report({environment, lines: [], notes: [noLogNote(environment, flags.source, sources)], source: null, sources})
    }

    const from = since === undefined ? undefined : await this.sinceTime(since, response.now)
    const selection = selectLines(response.lines.map((line) => stripTerminalControls(line)), {grep: flags.grep, limit: flags.lines, since: from})
    const size = response.sources.find(({id}) => id === source)?.size ?? 0
    const notes = selectionNotes(selection, {cut: size > TAIL_BYTES, filtered: from !== undefined || flags.grep !== undefined, from, received: response.lines.length})

    return this.report({environment, lines: selection.lines, notes, since: from === undefined ? undefined : new Date(from).toISOString(), source, sources})
  }

  private async read(source: string | undefined): Promise<LogsResponse> {
    const {name} = this.siteConfig
    const {edition} = await this.capabilities()
    if (edition === 'light') this.error(`Not supported by ${name}: logs need Loopress Full. Install Loopress Full.`)

    const tooOld = `The Loopress plugin on ${name} is too old for \`lps logs\`. Update it, then try again.`
    let response: Omit<LogsResponse, 'now'> & Partial<Pick<LogsResponse, 'now'>>
    try {
      const query = source === undefined ? '' : `?source=${source}`
      response = await this.wp.get<typeof response>(`loopress/v1/logs${query}`)
    } catch (error) {
      if (isNotFoundError(error)) this.error(tooOld)
      if (isForbiddenError(error) && !isFirewallBlock(error)) {
        this.error(`${name} refused the logs: the Application Password's user must be an administrator (a network administrator on a multisite).`)
      }

      throw error
    }

    // A plugin without its clock also sends the lines with their secrets.
    const {now} = response
    if (typeof now !== 'number') this.error(tooOld)
    return {...response, now}
  }

  private report(result: LogsResult): LogsResult {
    if (!this.jsonEnabled()) {
      for (const line of result.lines) this.log(line)
      for (const note of result.notes) this.logToStderr(note)
    }

    return result
  }

  // Durations count from the site's clock, the one that dated the lines.
  private async sinceTime(since: Since, now: number): Promise<number> {
    if (since.kind === 'date') return since.at
    if (since.kind === 'duration') return now * 1000 - since.ms

    const {entries} = await this.wp.get<{entries: Array<{at: string}>}>('loopress/v1/pushes')
    const at = Date.parse(entries[0]?.at ?? '')
    if (Number.isNaN(at)) this.error(`No push is recorded on ${this.siteConfig.name}. Give --since a duration or a date.`)
    return at
  }
}
