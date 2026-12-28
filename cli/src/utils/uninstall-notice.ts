// What a dry run warns about when the push uninstalls something: one sentence naming each, apart
// from the rest of the preview (under `warnings` in the JSON output, which the MCP server shows).
export function uninstallNotice(kind: 'PHP library' | 'plugin' | 'theme', names: string[]): string {
  const plural = kind === 'PHP library' ? 'PHP libraries' : `${kind}s`
  const what = names.length === 1 ? kind : plural
  // Composer resolves the libraries: what the preview knows is the requirements dropped, and a
  // dropped library stays when another one needs it.
  if (kind === 'PHP library') {
    return `This push drops the ${what} ${names.join(', ')} from composer.json: Composer uninstalls what nothing else requires, dependencies not named here included.`
  }

  return `This push uninstalls the ${what} ${names.join(', ')} from the site.`
}
