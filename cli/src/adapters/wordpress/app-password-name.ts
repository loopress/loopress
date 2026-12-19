import {hostname} from 'node:os'

const MAX_NAME_LENGTH = 100

/**
 * Name of the Application Password the CLI creates, shown in the site's wp-admin
 * (Users > Profile). Includes the machine so a person or provider leaving can be revoked.
 */
// Control characters (U+0000 to U+001F, U+007F) and the angle brackets wp-admin would show as markup.
function isStripped(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return code <= 0x1F || code === 0x7F || char === '<' || char === '>'
}

export function appPasswordName(): string {
  const machine = hostname().replaceAll(/./gsu, (char) => (isStripped(char) ? '' : char)).trim()
  const name = machine ? `Loopress CLI (${machine})` : 'Loopress CLI'
  return name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH - 1)})` : name
}
