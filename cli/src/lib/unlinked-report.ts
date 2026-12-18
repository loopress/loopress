import {ux} from '@oclif/core'

// Deployment records, drift reports and plugin audit reports are sent only for an environment
// linked to Loopress (`apiEnvironmentId`, set by `lps project link`). For any other site nothing
// leaves, not even the URL: this only tells, locally, once per command.
let hinted = false

export function isLinked(environment: undefined | {apiEnvironmentId?: string | undefined}): boolean {
  return Boolean(environment?.apiEnvironmentId)
}

export function hintUnlinked(url: string): void {
  if (hinted) return
  hinted = true
  ux.warn(`Not recorded on Loopress: ${url} is not linked, so nothing was sent. Run \`lps project link\`.`)
}
