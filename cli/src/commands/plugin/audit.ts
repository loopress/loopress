import got from 'got'
import pMap from 'p-map'

import type {EnvironmentConfig} from '../../types/config.js'

import {resolveAccountToken} from '../../adapters/cloud/account-token.js'
import {API_URL} from '../../adapters/cloud/api-client.js'
import {hintUnlinked, isLinked} from '../../adapters/cloud/unlinked-report.js'
import {LoopressCommand} from '../../core/base.js'
import {withSpinner} from '../../render/spinner.js'
import {fetchPluginInfo} from '../../resources/dependencies/wporg.js'
import {pinVersion, type PluginPin} from '../../types/plugin.js'
import {errorMessage, isRecord} from '../../utils/narrow.js'
import {compareVersions} from '../../utils/version.js'

type Advisory = {
  cve?: string | undefined
  fixedIn?: string | undefined
  score?: number | undefined
  severity?: string | undefined
  slug: string
  title: string
}

// The affected range of one advisory, from wpvulnerability's `operator` object.
type Range = {max?: Bound | undefined; min?: Bound | undefined}
type Bound = {op: string; version: string}

type HealthNote = {
  message: string
  slug: string
}

type AuditResult = {
  advisories: Advisory[]
  health: HealthNote[]
  status: 'clean' | 'issues'
}

const WPVULN_BASE = 'https://www.wpvulnerability.net/plugin'

export default class Audit extends LoopressCommand {
  static override description = 'Check the plugins in loopress.json for known vulnerabilities (wpvulnerability.net) and health issues'
  static override enableJsonFlag = true
  static override examples = ['$ lps plugin audit']
  static override flags = {}
  static override optionalEnvironment = true

  async run(): Promise<AuditResult> {
    const manifest = {...this.localConfig.plugins}
    const slugs = Object.keys(manifest)

    if (slugs.length === 0) {
      this.log('No plugins in loopress.json to audit.')
      return {advisories: [], health: [], status: 'clean'}
    }

    const advisories: Advisory[] = []
    const health: HealthNote[] = []
    // One spinner at a time: they share the terminal line.
    await pMap(Object.entries(manifest), async ([slug, pin]) => {
      const found = await withSpinner(`Auditing ${slug}`, async () => this.auditOne(slug, pinVersion(pin)))
      advisories.push(...found.advisories)
      health.push(...found.health)
    }, {concurrency: 1})

    // Print first: report() may set the exit code, and the console request must not delay the output.
    const result = this.report(advisories, health, slugs.length)
    await this.reportToConsole(advisories, health, manifest)

    // exit() throws before oclif prints the --json result, which a CI reading it needs most here.
    if (advisories.length > 0) {
      if (this.jsonEnabled()) process.exitCode = 1
      else this.exit(1)
    }

    return result
  }

  private async auditOne(slug: string, pinned: string): Promise<{advisories: Advisory[]; health: HealthNote[]}> {
    const [vulns, info] = await Promise.all([this.fetchVulnerabilities(slug), fetchPluginInfo(slug)])
    // "latest" is the newest WordPress.org release, the one a push installs: audit that version.
    // Unknown (WordPress.org unreachable), every advisory is reported, safer than none.
    const version = pinned === 'latest' && typeof info?.version === 'string' ? info.version : pinned
    const advisories = vulns
      .filter((v) => version === 'latest' || affects(version, v.range))
      .map(({range: _range, ...v}) => ({...v, slug}))
    const health = info ? describeHealth(slug, pinned, info) : []
    return {advisories, health}
  }

  private async fetchVulnerabilities(slug: string): Promise<Array<Omit<Advisory, 'slug'> & {range: Range}>> {
    let body: null | {data?: {vulnerability?: null | unknown[]}}
    try {
      body = await got(`${WPVULN_BASE}/${encodeURIComponent(slug)}/`, {
        timeout: {request: 10_000},
      }).json<typeof body>()
    } catch (error) {
      // Never swallow this into an empty list: a clean audit must mean "no advisories found",
      // not "the advisory service was unreachable". Fail the command instead.
      throw new Error(
        `Could not reach the vulnerability database (wpvulnerability.net) for "${slug}": ${errorMessage(error)}. ` +
          'Audit aborted so a service outage is not reported as a clean result.',
        {cause: error},
      )
    }

    // A 200 with the wrong shape (degraded service) must not read as "no advisories" either.
    // wpvulnerability.net answers `"vulnerability": null` when it has no advisories: that is an empty list.
    const list = body?.data?.vulnerability === null ? [] : body?.data?.vulnerability
    if (!Array.isArray(list) || list.some((raw) => !isRecord(raw))) {
      throw new TypeError(
        `Unexpected answer from the vulnerability database (wpvulnerability.net) for "${slug}". ` +
          'Audit aborted so a malformed response is not reported as a clean result.',
      )
    }

    // Already all objects (checked above), the filter only carries that to the type.
    return list.filter((raw) => isRecord(raw)).map((raw) => normalizeAdvisory(raw))
  }

  private report(advisories: Advisory[], health: HealthNote[], count: number): AuditResult {
    if (advisories.length === 0 && health.length === 0) {
      this.log(`No known vulnerabilities or health issues for ${count} plugin(s).`)
      return {advisories, health, status: 'clean'}
    }

    for (const a of advisories) this.log(`  ⚠ ${a.slug}: ${a.title}${advisoryMeta(a)}`)
    for (const h of health) this.log(`  · ${h.slug}: ${h.message}`)

    const noun = advisories.length === 1 ? 'advisory' : 'advisories'
    this.log(
      `\n${advisories.length} vulnerability ${noun}, ${health.length} health note(s). ` +
        'Vulnerability data: wpvulnerability.net.',
    )

    return {advisories, health, status: 'issues'}
  }

  // Best-effort, like `recordDeployment`: when a token is present and the environment is linked, sends the console the advisories
  // and health notes (slug, version, CVE, severity, fixed version, title). Silent on any failure,
  // and it never touches the output or the exit code.
  private async reportToConsole(advisories: Advisory[], health: HealthNote[], manifest: Record<string, PluginPin>): Promise<void> {
    try {
      const token = resolveAccountToken()
      const environment = this.siteConfig as EnvironmentConfig | undefined
      if (!token || !environment) return
      if (!isLinked(environment)) {
        hintUnlinked(environment.url)
        return
      }

      const sent = advisories.map(({cve, fixedIn, severity, slug, title}) => ({
        cve,
        fixedIn,
        severity,
        slug,
        title,
        version: pinVersion(manifest[slug] ?? 'latest'),
      }))
      await got.post(`${API_URL}/plugin-audits`, {
        headers: {Authorization: `Bearer ${token}`},
        json: {advisories: sent, health, url: environment.url},
        timeout: {request: 3000},
      })
    } catch {
      // non-blocking: reporting must never change the audit's outcome
    }
  }
}

function advisoryMeta(a: Advisory): string {
  const fixed = a.fixedIn ? `fixed in ${a.fixedIn}` : undefined
  const parts = [a.severity, a.cve, fixed].filter(Boolean)
  return parts.length > 0 ? ` (${parts.join(', ')})` : ''
}

function normalizeAdvisory(raw: Record<string, unknown>): Omit<Advisory, 'slug'> & {range: Range} {
  const cvss = isRecord(raw.cvss) ? raw.cvss : {}
  const sourceIds = Array.isArray(raw.source) ? raw.source.map((s: unknown) => (isRecord(s) && typeof s.id === 'string' ? s.id : '')) : []
  const cve = typeof raw.cve === 'string' ? raw.cve : sourceIds.find((id) => id.startsWith('CVE-'))

  const range = extractRange(raw)
  return {
    cve,
    fixedIn: range.max?.op === 'lt' ? range.max.version : undefined,
    range,
    score: typeof cvss.score === 'number' ? cvss.score : undefined,
    severity: typeof cvss.severity === 'string' ? cvss.severity : undefined,
    title: typeof raw.name === 'string' ? decodeEntities(raw.name) : 'Unnamed advisory',
  }
}

// wpvulnerability's `operator`: `max_version` with `max_operator` "lt" (fixed in that version),
// "le" (affected up to it, no fix yet) or "eq" (that version only), and an optional lower bound `min_version` with
// `min_operator` "gt" or "ge". No upper bound means every version from the lower one on.
function toBound(version: unknown, operator: unknown): Bound | undefined {
  return typeof version === 'string' && version !== '' && typeof operator === 'string' ? {op: operator, version} : undefined
}

function extractRange(raw: Record<string, unknown>): Range {
  const op = isRecord(raw.operator) ? raw.operator : {}
  return {max: toBound(op.max_version, op.max_operator), min: toBound(op.min_version, op.min_operator)}
}

// A bound we can't evaluate (odd version strings, unknown operator) counts as affected: a false
// positive is safer than hiding an advisory.
function affects(version: string, range: Range): boolean {
  const within = (bound: Bound | undefined, ok: Record<string, (order: number) => boolean>): boolean => {
    if (!bound) return true
    const order = compareVersions(version, bound.version)
    const check = Object.hasOwn(ok, bound.op) ? ok[bound.op] : undefined
    return order === null || !check || check(order)
  }

  return (
    within(range.min, {ge: (o) => o >= 0, gt: (o) => o > 0}) && within(range.max, {eq: (o) => o === 0, le: (o) => o <= 0, lt: (o) => o < 0})
  )
}

// Advisory names come HTML-encoded ("WPForms &#8211; AI Form Builder").
function decodeEntities(text: string): string {
  return text
    .replaceAll(/&#(\d+);/gu, (_, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
}

function describeHealth(slug: string, pinned: string, info: Record<string, unknown>): HealthNote[] {
  const notes: HealthNote[] = []

  if (info.closed === true) {
    notes.push({message: 'removed from the WordPress.org directory', slug})
  }

  const requiresPhp = typeof info.requires_php === 'string' ? info.requires_php : null
  if (requiresPhp) notes.push({message: `requires PHP ${requiresPhp}`, slug})

  const latest = typeof info.version === 'string' ? info.version : null
  const behindLatest = latest ? compareVersions(pinned, latest) : null
  if (latest && pinned !== 'latest' && behindLatest !== null && behindLatest < 0) {
    notes.push({message: `pinned to ${pinned}, latest is ${latest}`, slug})
  }

  const lastUpdated = typeof info.last_updated === 'string' ? info.last_updated : null
  if (lastUpdated) {
    const years = (Date.now() - parseWordPressDate(lastUpdated)) / (365 * 24 * 3600 * 1000)
    if (years > 2) notes.push({message: `last updated ${lastUpdated.slice(0, 10)} (possibly abandoned)`, slug})
  }

  return notes
}

// WordPress.org's plugins API returns `last_updated` as "2015-03-04 10:00am GMT", which
// Date.parse() reads as NaN. Rewrite that form to ISO, and leave anything else to Date.parse().
function parseWordPressDate(value: string): number {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2})(am|pm) GMT$/iu.exec(value)
  if (!match) return Date.parse(value)
  const [, day, hour, minute, half] = match
  const hours = (Number(hour) % 12) + (half?.toLowerCase() === 'pm' ? 12 : 0)
  return Date.parse(`${day}T${String(hours).padStart(2, '0')}:${minute}:00Z`)
}
