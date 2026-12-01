// Keeps a renamed command reachable under its old name: the aliases run it without being listed
// in `--help`. A deprecation warning is the caller's job (see the prerun hook).
export function withHiddenAliases<T extends abstract new (...args: never[]) => unknown>(
  command: T,
  aliases: string[],
): T {
  return Object.defineProperty(command, 'hiddenAliases', {configurable: true, enumerable: true, value: aliases})
}
