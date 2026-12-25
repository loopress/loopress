// Hooks that restrict something: a callback on one of them that throws and is caught skips the
// restriction. Mirror of the plugin's SecurityHooks::NAMES, which is what a real push warns from;
// this copy only serves `--dry-run`, which never reaches the site.
export const SECURITY_HOOKS = ['user_has_cap', 'map_meta_cap', 'rest_authentication_errors', 'authenticate', 'determine_current_user']

const GROUP = /#\[([^\]]*)\]/gu
const MEMBER = /\b(?:Action|Filter)\(([^)]*)\)/gu
const LINE_COMMENT = /\/\/[^\n]*/gu

function stripComments(content: string): string {
  let out = ''
  let rest = content
  for (let start = rest.indexOf('/*'); start !== -1; start = rest.indexOf('/*')) {
    const end = rest.indexOf('*/', start + 2)
    out += rest.slice(0, start) + ' '
    rest = end === -1 ? '' : rest.slice(end + 2)
  }

  return (out + rest).replaceAll(LINE_COMMENT, ' ')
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

const HOOK_ATTRIBUTE = /#\[[^\]]*\b(?<name>Action|Filter|Cron)\b/u

// A hook file with `#[Action]` but without its `use` line registers nothing: PHP takes it for an
// attribute of an unknown class, and says nothing. Looks at the raw text, comments included: a
// missed warning is better than one on a file that works.
export function idleHookWarnings(filename: string, content: string): string[] {
  const name = HOOK_ATTRIBUTE.exec(content)?.groups?.name
  if (name === undefined || /\bLoopress\\Hooks\b/iu.test(content)) return []
  return [`hooks/${filename}.php: #[${name}] is not imported, so nothing in the file will run. Add \`use Loopress\\Hooks\\Attribute\\${name};\` above the class.`]
}
