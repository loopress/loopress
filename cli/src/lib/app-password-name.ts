import {hostname} from 'node:os'

const MAX_NAME_LENGTH = 100

/**
 * Name of the Application Password the CLI creates, shown in the site's wp-admin
 * (Users > Profile). Includes the machine so a person or provider leaving can be revoked.
 */
export function appPasswordName(): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const machine = hostname().replaceAll(/[\u{0}-\u{1F}\u{7F}<>]/gu, '').trim()
  const name = machine ? `Loopress CLI (${machine})` : 'Loopress CLI'
  return name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH - 1)})` : name
}
