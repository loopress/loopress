import {getCapabilities} from './capabilities.js'
import {isLocalEnvironment, type WpClient} from './wp-client.js'

// What wp_get_environment_type() says, in the CLI's vocabulary: WordPress calls local "local" or
// "development" (`development` is the older name of the same thing).
export function siteEnvironmentType(reported: string): string {
  return reported === 'development' ? 'local' : reported
}

export function environmentTypeFix(chosen: string): string {
  return chosen === 'local'
    ? `Set WP_ENVIRONMENT_TYPE to "local" on the site (\`define( 'WP_ENVIRONMENT_TYPE', 'local' );\` in wp-config.php, or with DDEV \`ddev config --web-environment-add=WP_ENVIRONMENT_TYPE=local\`), or run \`lps project config\` again, which saves the type the site reports.`
    : 'Set WP_ENVIRONMENT_TYPE on the site, or run `lps project config` again, which saves the type the site reports.'
}

// A message when the type chosen in the config is not the one the site reports, else undefined.
export function environmentTypeMismatch(name: string, chosen: string | undefined, reported: string): string | undefined {
  if (siteEnvironmentType(reported) === chosen) return undefined
  return `"${name}" is configured as type "${chosen}", but the site says "${reported}" (wp_get_environment_type()). ${environmentTypeFix(chosen ?? '')}`
}

// Refuses what relies on type "local" (dev packages, copying content in) when the site does not
// say it is local. A site that cannot be asked (offline, plugin too old) is let through: the
// command then fails on its own request, and nothing here may block a deployment (rule 3).
export async function assertLocalTypeMatchesSite(wp: WpClient, environment: undefined | {name?: string; type?: string}): Promise<void> {
  if (!isLocalEnvironment(environment)) return
  let reported: string
  try {
    reported = (await getCapabilities(wp, environment?.name ?? 'the site')).environmentType
  } catch {
    return
  }

  const mismatch = environmentTypeMismatch(environment?.name ?? 'the site', environment?.type, reported)
  if (mismatch) throw new Error(`${mismatch} Nothing was changed.`)
}
