// Hooks that restrict something: a callback on one of them that throws and is caught skips the
// restriction. Mirror of the plugin's SecurityHooks::NAMES, which is what a real push warns from;
// this copy only serves `--dry-run`, which never reaches the site.
export const SECURITY_HOOKS = ['user_has_cap', 'map_meta_cap', 'rest_authentication_errors', 'authenticate', 'determine_current_user']

const ATTRIBUTE = /#\[\s*(?:\\?\w+\\)*(?:Action|Filter)\(([^)]*)\)\s*\]/gu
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
  for (const match of content.matchAll(ATTRIBUTE)) {
    const args = match[1] ?? ''
    const hook = stringArg(args, 'hook', 0)
    if (hook === undefined || !SECURITY_HOOKS.includes(hook) || stringArg(args, 'onError', 3) === 'throw') continue
    const method = METHOD.exec(content.slice(match.index + match[0].length))?.[1] ?? 'a method'
    warnings.push(
      `hooks/${filename}.php: ${method}() is on the security hook '${hook}': if it throws, its restriction is skipped. Add onError: 'throw'.`,
    )
  }

  return warnings
}
