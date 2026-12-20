import {Command} from '@oclif/core'

export default class SentryTest extends Command {
  static override description = 'Throw a test error to check Sentry reporting'
  static override hidden = true

  run(): Promise<void> {
    return Promise.reject(new Error('Sentry test error from `lps sentry-test`'))
  }
}
