import {Command} from '@oclif/core'

export default class SentryTest extends Command {
  static override description = 'Throw a test error to verify Sentry error reporting is wired up correctly'
  static override hidden = true

  run(): Promise<void> {
    return Promise.reject(new Error('Sentry test error from `lps sentry-test`'))
  }
}
