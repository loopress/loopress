import {Command} from '@oclif/core'

import {renderResultPage, waitForLocalCallback} from '../adapters/browser/local-callback-server.js'
import {authManager} from '../config/auth.manager.js'

// What logging in consents to. One source: the console shows the same text on its authorize page.
const CLOUD_REPORTS_NOTICE =
  'Logging in lets the CLI send deployment records (target URL, status, command, Git commit), drift reports ' +
  '(target URL, status, the names of what differs) and plugin audit reports (plugin slugs, versions, advisories), ' +
  'for sites linked to Loopress only (`lps project link`). Never credentials or content. ' +
  'To stop, run `lps logout` and unset LOOPRESS_ACCOUNT_TOKEN and LOOPRESS_TOKEN.'

const CONSOLE_URL = 'https://console.loopress.dev'

export default class Login extends Command {
  static override description = 'Log in to the Loopress console'
  static override examples = ['$ lps login']

  async run(): Promise<void> {
    const {email, token} = await this.waitForCallback()

    authManager.setAuth({email, savedAt: new Date().toISOString(), token})

    const emailSuffix = email ? ` as ${email}` : ''
    this.log(`\nLogged in${emailSuffix}. You're all set!`)
    this.log(`\n${CLOUD_REPORTS_NOTICE}`)
  }

  private async waitForCallback(): Promise<{email?: string | undefined; token: string}> {
    return waitForLocalCallback<{email?: string | undefined; token: string}>({
      allowedOrigins: [CONSOLE_URL],
      buildUrl(callbackBaseUrl, state) {
        const callbackUrl = encodeURIComponent(`${callbackBaseUrl}/callback?state=${state}`)
        return `${CONSOLE_URL}/cli-auth?callbackUrl=${callbackUrl}`
      },
      handleRequest(url, {resolveWithPage, respondBadRequest}) {
        const token = url.searchParams.get('token')

        if (!token) {
          respondBadRequest('Missing token')
          return
        }

        const email = url.searchParams.get('email') ?? undefined
        resolveWithPage(SUCCESS_PAGE, {email, token})
      },
      log: (message) => { this.log(message); },
      openingMessage: 'Opening Loopress console in your browser...',
      timeoutMessage: 'Login timed out after 5 minutes. Please try again.',
    })
  }
}

const SUCCESS_PAGE = renderResultPage({
  background: '#f0fdf4',
  heading: 'Login successful!',
  headingColor: '#15803d',
  icon: '✅',
  tabTitle: 'Logged in',
})
