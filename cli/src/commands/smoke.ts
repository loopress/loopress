import {LoopressCommand} from '../lib/base.js'
import {errorMessage} from '../lib/narrow.js'
import {formatRuntimeError, HOOK_FILES_RESOURCE, type RuntimeError} from '../lib/php-files-command.js'
import {isForbiddenError, isNotFoundError} from '../lib/wp-client.js'
import {PAGES_ENDPOINT, type RemotePage} from '../utils/page-format.js'
import {pluralize} from '../utils/pluralize.js'

export type SmokeCheck = {message?: string; ok: boolean; status?: number; target: string}

export type SmokeResult = {
  checks: SmokeCheck[]
  environment: string
  ok: boolean
  url: string
}

const REQUEST_TIMEOUT_MS = 10_000
const PARALLEL_REQUESTS = 4
// What WordPress prints when a fatal error stops a page (it answers 500, but a host or a cache
// in front can turn it into a 200).
const CRITICAL_ERROR = /There has been a critical error on this (?:website|site)/iu

// A 4xx is not a failure: a draft page or a login wall answers 404 or 403 by design.
export function judgeResponse(status: number, body: string): string | undefined {
  if (status >= 500) return `HTTP ${status}`
  if (CRITICAL_ERROR.test(body)) return `WordPress critical error page (HTTP ${status})`
  return undefined
}

async function probe(target: string): Promise<SmokeCheck> {
  try {
    const response = await fetch(target, {signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)})
    const problem = judgeResponse(response.status, await response.text())
    return {...(problem && {message: problem}), ok: !problem, status: response.status, target}
  } catch (error) {
    return {message: errorMessage(error), ok: false, target}
  }
}

async function probeAll(targets: string[]): Promise<SmokeCheck[]> {
  const results: SmokeCheck[] = []
  let next = 0
  const worker = async () => {
    for (const [index, target] of targets.entries()) {
      if (index < next) continue
      next = index + 1
      // eslint-disable-next-line no-await-in-loop -- each worker takes the next URL once its request ends
      results[index] = await probe(target)
    }
  }

  await Promise.all(Array.from({length: Math.min(PARALLEL_REQUESTS, targets.length)}, worker))
  return results
}

export default class Smoke extends LoopressCommand {
  static override description =
    'Request the home page and every Loopress page on the targeted environment, and fail on a 5xx, a WordPress critical error or a hook runtime error'

  static override enableJsonFlag = true
  static override examples = ['$ lps push && lps smoke', '$ lps smoke --env staging --json']

  async run(): Promise<SmokeResult> {
    const {name, url} = this.siteConfig
    const targets = [url, ...(await this.pageLinks())]
    const unique = [...new Set(targets)]

    // The hooks are read after the requests: a hook that throws on a page records its error then.
    const checks = await probeAll(unique)
    checks.push(await this.checkHooks())

    for (const check of checks) {
      const status = check.status === undefined ? '' : ` ${check.status}`
      const detail = check.message ? `  ${check.message}` : ''
      this.out(`${check.ok ? '✓' : '✗'} ${check.target}${status}${detail}`)
    }

    const failed = checks.filter((check) => !check.ok).length
    const ok = failed === 0
    const pageCount = unique.length
    this.out('')
    this.out(ok ? `${pluralize(pageCount, 'URL')} answered, no hook error.` : `${pluralize(failed, 'check')} failed.`)
    if (!ok) process.exitCode = 1

    return {checks, environment: name, ok, url}
  }

  private async checkHooks(): Promise<SmokeCheck> {
    const target = 'hooks'
    type HookFile = {error?: string; filename: string; runtimeError?: RuntimeError}
    let files: HookFile[]
    try {
      const listed = await this.wp.get<HookFile[]>(HOOK_FILES_RESOURCE.endpoint)
      files = Array.isArray(listed) ? listed : []
    } catch (error) {
      if (isNotFoundError(error)) return {ok: true, target} // Loopress Light has no hooks
      return {message: errorMessage(error), ok: false, target}
    }

    const problems = files.flatMap((file) => [
      ...(file.error ? [`hooks/${file.filename}.php: ${file.error}`] : []),
      ...(file.runtimeError ? [`hooks/${file.filename}.php: ${formatRuntimeError(file.runtimeError)}`] : []),
    ])
    return problems.length > 0 ? {message: problems.join('\n  '), ok: false, target} : {ok: true, target}
  }

  private out(message: string): void {
    if (!this.jsonEnabled()) this.log(message)
  }

  private async pageLinks(): Promise<string[]> {
    try {
      const pages = await this.wp.get<RemotePage[]>(PAGES_ENDPOINT)
      return pages.map((page) => page.link).filter(Boolean)
    } catch (error) {
      // Loopress Light, or credentials that can't list them: the home page alone is still checked.
      if (isNotFoundError(error) || isForbiddenError(error)) return []
      throw error
    }
  }
}
