// Hooks that restrict something: a callback on one of them that throws and is caught skips the
// restriction. Mirror of the plugin's SecurityHooks::NAMES, which is what a real push warns from;
// this copy only serves `--dry-run`, which never reaches the site.
export const SECURITY_HOOKS = ['user_has_cap', 'map_meta_cap', 'rest_authentication_errors', 'authenticate', 'determine_current_user']

const GROUP = /#\[([^\]]*)\]/gu
const MEMBER = /\b(?:Action|Filter)\(([^)]*)\)/gu
// Strings are matched along with comments, so a `//` or `#` inside one does not start a comment.
const STRING_OR_COMMENT = new RegExp(
  [
    // Group 1: a quoted string, or a heredoc whose end marker is group 2.
    String.raw`('[^'\\]*(?:\\[\s\S][^'\\]*)*'|"[^"\\]*(?:\\[\s\S][^"\\]*)*"|<<<[ \t]*["']?(\w+)["']?\r?\n[\s\S]*?\n[ \t]*\2\b)`,
    String.raw`\/\*[\s\S]*?(?:\*\/|$)`,
    String.raw`(?:\/\/|#(?!\[))[^\n]*`,
  ].join('|'),
  'gu',
)

function stripComments(content: string): string {
  return content.replaceAll(STRING_OR_COMMENT, (_match, string?: string) => string ?? ' ')
}

function stripCommentsAndStrings(content: string): string {
  return content.replaceAll(STRING_OR_COMMENT, (_match, string?: string) => (string === undefined ? ' ' : "''"))
}

function* attributeArgs(code: string): Generator<{args: string; end: number}> {
  for (const group of code.matchAll(GROUP)) {
    for (const match of (group[1] ?? '').matchAll(MEMBER)) yield {args: match[1] ?? '', end: group.index + group[0].length}
  }
}

const METHOD = /function\s+(\w+)/u

function stringArg(args: string, name: string, position: number): string | undefined {
  const named = new RegExp(String.raw`\b${name}\s*:\s*(['"])(.*?)\1`, 'u').exec(args)
  if (named) return named[2]
  const part = args.split(',')[position]?.trim()
  return part ? /^(['"])(.*)\1$/u.exec(part)?.[2] : undefined
}

// One warning per #[Filter]/#[Action] on a security hook that does not declare onError: 'throw'.
export function securityHookWarnings(filename: string, content: string): string[] {
  const warnings: string[] = []
  const code = stripComments(content)
  for (const {args, end} of attributeArgs(code)) {
    const hook = stringArg(args, 'hook', 0)
    if (hook === undefined || !SECURITY_HOOKS.includes(hook) || stringArg(args, 'onError', 3) === 'throw') continue
    const method = METHOD.exec(code.slice(end))?.[1] ?? 'a method'
    warnings.push(
      `hooks/${filename}.php: ${method}() is on the security hook '${hook}': if it throws, its restriction is skipped. Add onError: 'throw'.`,
    )
  }

  return warnings
}

const HOOK_ATTRIBUTES = new Set(['action', 'cron', 'filter'])
const ATTRIBUTE_NAME = /^\s*([\w\\]+)/u
const USE = /\buse\s([^();]+);/giu

// What each `use` line of the file makes available: local name (lowercase) to full name.
function imports(code: string): Map<string, string> {
  const names = new Map<string, string>()
  for (const [, statement = ''] of code.matchAll(USE)) {
    const brace = statement.indexOf('{')
    const prefix = brace === -1 ? '' : statement.slice(0, brace).trim()
    for (const item of statement.slice(brace + 1).replaceAll('}', '').split(',')) {
      const [path = '', as, alias] = item.trim().split(/\s+/u, 3)
      const full = `${prefix}${path}`.replace(/^\\/u, '')
      names.set(((as?.toLowerCase() === 'as' ? alias : undefined) ?? full.split('\\').at(-1) ?? '').toLowerCase(), full)
    }
  }

  return names
}

function resolve(written: string, names: Map<string, string>): string {
  if (written.startsWith('\\')) return written.slice(1)
  const [head = '', ...rest] = written.split('\\')
  return [names.get(head.toLowerCase()) ?? head, ...rest].join('\\')
}

// The attribute name (`Action`) when this part of a `#[...]` group is a hook attribute that does
// not resolve to Loopress's.
function unimported(part: string, names: Map<string, string>): string | undefined {
  const written = ATTRIBUTE_NAME.exec(part)?.[1] ?? ''
  const name = written.split('\\').at(-1) ?? ''
  if (!HOOK_ATTRIBUTES.has(name.toLowerCase())) return undefined
  return resolve(written, names).toLowerCase() === `loopress\\hooks\\attribute\\${name}`.toLowerCase() ? undefined : name
}

// A hook file with `#[Action]` but without its `use` line registers nothing: PHP takes it for an
// attribute of an unknown class, and says nothing.
export function idleHookWarnings(filename: string, content: string): string[] {
  const code = stripCommentsAndStrings(content)
  const names = imports(code)
  // Arguments are split apart too: none of their pieces is named like a hook attribute.
  const parts = code.matchAll(GROUP).flatMap((group) => (group[1] ?? '').split(','))
  const missing = new Set(parts.map((part) => unimported(part, names)).filter((name) => name !== undefined))

  return [...missing].map(
    (name) => `hooks/${filename}.php: #[${name}] is not imported, so nothing in the file will run for it. Add \`use Loopress\\Hooks\\Attribute\\${name};\` above the class.`,
  )
}
