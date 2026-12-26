import got from 'got'

import {withSpinner} from '../../render/spinner.js'
import {resolveAccountToken} from './account-token.js'
import {API_URL} from './api-client.js'
import {withCloudBudget} from './cloud-budget.js'
import {hintUnlinked, isLinked} from './unlinked-report.js'

// The only way the command framework (push-command.ts, diff-command.ts) reaches the Loopress
// cloud. Everything here is best effort (principle 3): nothing is sent without an account token,
// each call runs under the run's cloud budget (cloud-budget.ts) so a push or a diff never waits on
// the cloud for long, and no error comes out. Only an environment linked to Loopress is reported: an unlinked site sends
// nothing, not even its URL, and only gets a one-line local hint.

// What the framework sends: a push's deployment record, a diff's verdict.
type CloudReport = {
  // Built only once a token is known, so a run without one does no work for it (`git` calls).
  body: () => Record<string, unknown>
  // The site the report is about: sent only when it carries an `apiEnvironmentId`.
  environment: {apiEnvironmentId?: string | undefined; url: string}
  path: '/deployments' | '/drift-reports'
  // Shown while it is sent, when the caller shows progress.
  spinner?: string
}

// Whether a report about this environment would be sent, for work that must happen before the report
// is built. Says nothing (sendCloudReport() gives the unlinked hint) and never throws.
export function willReport(environment: {apiEnvironmentId?: string | undefined}): boolean {
  try {
    return isLinked(environment) && Boolean(resolveAccountToken())
  } catch {
    return false
  }
}

export async function sendCloudReport({body, environment, path, spinner}: CloudReport): Promise<void> {
  try {
    const token = resolveAccountToken()
    if (!token) return
    if (!isLinked(environment)) {
      hintUnlinked(environment.url)
      return
    }

    const send = async (): Promise<unknown> =>
      withCloudBudget((timeoutMs) =>
        got.post(`${API_URL}${path}`, {
          headers: {Authorization: `Bearer ${token}`},
          json: body(),
          timeout: {request: timeoutMs},
        }),
      )
    await (spinner === undefined ? send() : withSpinner(spinner, send))
  } catch {
    // non-blocking: reporting must never change a command's outcome
  }
}
