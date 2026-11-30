import {Command} from '@oclif/core'

import {configManager} from '../../config/project-config.manager.js'

export default class TelemetryDisable extends Command {
  static override description = 'Disable error reporting to Sentry'
  static override examples = ['$ lps telemetry disable']

  run(): Promise<void> {
    if (configManager.getTelemetryConsent() === false) {
      this.log('Error reporting is already disabled.')
      return Promise.resolve()
    }

    configManager.setTelemetryDisabled(true)
    this.log('Error reporting disabled.')
    return Promise.resolve()
  }
}
