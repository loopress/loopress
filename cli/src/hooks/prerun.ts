import type {Hook} from '@oclif/core'

import {askTelemetryConsent} from '../adapters/cloud/telemetry-consent.js'

const hook: Hook.Prerun = async function ({argv, Command}) {
  // `lps api ...` became `lps route ...`: the old topic still runs through a hidden alias.
  if (Command.id.startsWith('route:') && process.argv[2] === 'api') this.warn('`lps api` is now `lps route`, the old name will be removed at 1.0')

  // `telemetry` commands set the answer themselves, `--json` output must stay machine readable.
  if (Command.id.startsWith('telemetry') || argv.includes('--json')) return
  try {
    await askTelemetryConsent()
  } catch {
    // Ctrl+C on the question: stop here, the conventional SIGINT exit code.
    this.exit(130)
  }
}

export default hook
