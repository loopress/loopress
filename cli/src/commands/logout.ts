import {Command} from '@oclif/core'

import {authManager} from '../config/auth.manager.js'

export default class Logout extends Command {
  static override description = 'Log out from the Loopress console'
  static override examples = ['$ lps logout']

  run(): Promise<void> {
    const auth = authManager.getAuth()

    if (!auth) {
      this.log('You are not logged in.')
      return Promise.resolve()
    }

    authManager.clearAuth()
    const emailSuffix = auth.email ? ` (${auth.email})` : ''
    this.log(`Logged out${emailSuffix}.`)
    return Promise.resolve()
  }
}
