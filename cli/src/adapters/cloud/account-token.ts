import {authManager} from '../../config/auth.manager.js'

let warned = false

/**
 * The account token: `LOOPRESS_ACCOUNT_TOKEN`, then the deprecated `LOOPRESS_TOKEN`
 * (with a one-line warning), then the one saved by `lps login`.
 */
export function resolveAccountToken(): null | string {
  const named = process.env.LOOPRESS_ACCOUNT_TOKEN
  if (named) return named

  const legacy = process.env.LOOPRESS_TOKEN
  if (legacy) {
    if (!warned) {
      warned = true
      process.stderr.write('Warning: LOOPRESS_TOKEN is deprecated, rename it to LOOPRESS_ACCOUNT_TOKEN.\n')
    }

    return legacy
  }

  return authManager.getAuth()?.token ?? null
}
