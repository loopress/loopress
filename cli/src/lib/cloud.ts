import got from 'got'

import {resolveAccountToken} from './account-token.js'
import {API_URL} from './api-client.js'
import {withCloudBudget} from './cloud-budget.js'
import {withSpinner} from './spinner.js'
import {warnIfUnlinked} from './unlinked-report.js'

// The only way the command framework (push-command.ts, diff-command.ts) reaches the Loopress
// cloud. Everything here is best effort (principle 3): nothing is sent without an account token,
// each call runs under the run's cloud budget (cloud-budget.ts) so a push or a diff never waits on
// the cloud for long, and no error comes out, an unlinked site only gets a one-line warning.

// What the framework sends: a push's deployment record, a diff's verdict.
type CloudReport = {
  // Built only once a token is known, so a run without one does no work for it (`git` calls).
  body: () => Record<string, unknown>
  path: '/deployments' | '/drift-reports'
  // The site the report is about, named in the unlinked warning.
  siteUrl: string
  // Shown while it is sent, when the caller shows progress.
  spinner?: string
}

export async function sendCloudReport({body, path, siteUrl, spinner}: CloudReport): Promise<void> {
  try {
    const token = resolveAccountToken()
    if (!token) return

    const send = async (): Promise<unknown> =>
      withCloudBudget((timeoutMs) =>
        got.post(`${API_URL}${path}`, {
          headers: {Authorization: `Bearer ${token}`},
          json: body(),
          timeout: {request: timeoutMs},
        }),
      )
    await (spinner === undefined ? send() : withSpinner(spinner, send))
  } catch (error) {
    // non-blocking, but an unlinked site is worth a hint
    warnIfUnlinked(error, siteUrl)
  }
}
