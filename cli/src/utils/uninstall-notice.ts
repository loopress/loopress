// What a dry run warns about when the push uninstalls something: one sentence naming each, apart
// from the rest of the preview (under `warnings` in the JSON output, which the MCP server shows).
export function uninstallNotice(kind: 'PHP library' | 'plugin' | 'theme', names: string[]): string {
  const plural = kind === 'PHP library' ? 'PHP libraries' : `${kind}s`
  const what = names.length === 1 ? kind : plural
  return `This push uninstalls the ${what} ${names.join(', ')} from the site.`
}
