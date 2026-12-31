import {parsePhp, type PhpStatement, type PhpToken, phpTokens} from '../../utils/php-source.js'

// Hooks that restrict something: a callback on one of them that throws and is caught skips the
// restriction. Mirror of the plugin's SecurityHooks::NAMES, which is what a real push warns from;
// this copy only serves `--dry-run`, which never reaches the site.
export const SECURITY_HOOKS = ['user_has_cap', 'map_meta_cap', 'rest_authentication_errors', 'authenticate', 'determine_current_user']

const OPENING = new Set(['(', '[', 'T_ATTRIBUTE', 'T_CURLY_OPEN', 'T_DOLLAR_OPEN_CURLY_BRACES', '{'])
const CLOSING = new Set([')', ']', '}'])

type Attribute = {args: PhpToken[][]; end: number; name: string}

// A file without its opening tag, which a push refuses, is still read as PHP.
function tokensOf(content: string): PhpToken[] {
  return phpTokens(`${content.includes('<?') ? '' : '<?php '}${content}`) ?? []
}

// The comma-separated items of the bracket opened at `open`, and the index of its closing one.
function listAt(tokens: PhpToken[], open: number): {end: number; items: PhpToken[][]} {
  const items: PhpToken[][] = [[]]
  let depth = 1
  let end = open + 1
  for (; end < tokens.length; end += 1) {
    const token = tokens[end]
    if (!token) break
    if (OPENING.has(token.type)) depth += 1
    else if (CLOSING.has(token.type)) depth -= 1
    if (depth === 0) break
    if (depth === 1 && token.type === ',') items.push([])
    else items.at(-1)?.push(token)
  }

  return {end, items}
}

// Every attribute of the file, grouped ones (`#[A, B(1)]`) one by one. `end`: where its group ends.
function attributes(tokens: PhpToken[]): Attribute[] {
  return tokens.flatMap((token, index) => {
    if (token.type !== 'T_ATTRIBUTE') return []
    const {end, items} = listAt(tokens, index)
    return items.map((item) => ({args: item[1]?.type === '(' ? listAt(item, 1).items : [], end, name: item[0]?.text ?? ''}))
  })
}

function lastSegment(name: string): string {
  return name.split('\\').at(-1) ?? ''
}

function stringArg(args: PhpToken[][], name: string, position: number): string | undefined {
  const named = args.find((arg) => arg[0]?.text === name && arg[1]?.type === ':')
  const value = named?.slice(2) ?? args[position]
  return value?.length === 1 && value[0]?.type === 'T_CONSTANT_ENCAPSED_STRING' ? value[0].text.slice(1, -1) : undefined
}

// The name of the first function declared from `start` on (`function &name` included).
function methodAfter(tokens: PhpToken[], start: number): string {
  const names = tokens.slice(start).filter((token) => token.type !== '&')
  return names.find((token, index) => names[index - 1]?.type === 'T_FUNCTION' && token.type !== '(')?.text ?? 'a method'
}

// One warning per #[Filter]/#[Action] on a security hook that does not declare onError: 'throw'.
export function securityHookWarnings(filename: string, content: string): string[] {
  const tokens = tokensOf(content)
  const warnings: string[] = []
  for (const {args, end, name} of attributes(tokens)) {
    if (!['Action', 'Filter'].includes(lastSegment(name))) continue
    const hook = stringArg(args, 'hook', 0)
    if (hook === undefined || !SECURITY_HOOKS.includes(hook) || stringArg(args, 'onError', 3) === 'throw') continue
    warnings.push(
      `hooks/${filename}.php: ${methodAfter(tokens, end)}() is on the security hook '${hook}': if it throws, its restriction is skipped. Add onError: 'throw'.`,
    )
  }

  return warnings
}

const HOOK_ATTRIBUTES = new Set(['action', 'cron', 'filter'])

// What the `use` line starting at `start` makes available: local name (lowercase) to full name.
function importsOf(tokens: PhpToken[], start: number): Array<[string, string]> {
  const line = tokens.slice(start + 1, tokens.findIndex((token, index) => index > start && token.type === ';'))
  if (line.some((token) => token.type === '(')) return [] // a closure's `use (...)`
  const brace = line.findIndex((token) => token.type === '{')
  const prefix = brace === -1 ? '' : (line[0]?.text ?? '')
  return listAt(line, brace).items.flatMap((item) => {
    const [path, as, alias] = item
    if (!path) return [] // after a trailing comma
    const full = `${prefix}${path.text}`.replace(/^\\/u, '')
    return [[(alias && as?.type === 'T_AS' ? alias.text : lastSegment(full)).toLowerCase(), full]]
  })
}

// Every name the file imports. A `use` inside a class body is a trait's, not an import.
export function importsIn(tokens: PhpToken[]): Map<string, string> {
  const braces: boolean[] = [] // open ones, true for a namespace's own
  let namespace = false
  const imports = tokens.flatMap((token, index) => {
    // A brace opens a namespace when `namespace` came before it, with no `;` in between.
    if (token.type === '}') braces.pop()
    if (OPENING.has(token.type) && token.text.endsWith('{')) braces.push(namespace)
    if (token.type === 'T_NAMESPACE') namespace = true
    else if (token.type === ';' || token.text.endsWith('{')) namespace = false

    return token.type === 'T_USE' && braces.every(Boolean) ? importsOf(tokens, index) : []
  })
  return new Map(imports)
}

export function resolveName(written: string, names: Map<string, string>): string {
  if (written.startsWith('\\')) return written.slice(1)
  const [head = '', ...rest] = written.split('\\')
  return [names.get(head.toLowerCase()) ?? head, ...rest].join('\\')
}

// The attribute name (`Action`) when it is a hook attribute that does not resolve to Loopress's.
function unimported(written: string, names: Map<string, string>): string | undefined {
  const name = lastSegment(written)
  if (!HOOK_ATTRIBUTES.has(name.toLowerCase())) return undefined
  return resolveName(written, names).toLowerCase() === `loopress\\hooks\\attribute\\${name}`.toLowerCase() ? undefined : name
}

// A hook file with `#[Action]` but without its `use` line registers nothing: PHP takes it for an
// attribute of an unknown class, and says nothing.
export function idleHookWarnings(filename: string, content: string): string[] {
  const tokens = tokensOf(content)
  const names = importsIn(tokens)
  const missing = new Set(attributes(tokens).map(({name}) => unimported(name, names)).filter((name) => name !== undefined))

  return [...missing].map(
    (name) => `hooks/${filename}.php: #[${name}] is not imported, so nothing in the file will run for it. Add \`use Loopress\\Hooks\\Attribute\\${name};\` above the class.`,
  )
}

type Range = {end: number; start: number}

const inside = (ranges: Range[], index: number): boolean => ranges.some(({end, start}) => index > start && index < end)

// The body of the function whose `function` keyword is at `start`, undefined when it has none.
function bodyAt(tokens: PhpToken[], start: number): Range | undefined {
  const open = tokens.findIndex((token, index) => index > start && (token.type === '{' || token.type === ';'))
  return tokens[open]?.type === '{' ? {end: listAt(tokens, open).end, start: open} : undefined
}

// Whether the function whose `function` keyword is at `start` can give a value back. True too when
// it always ends by throwing or exiting, or has no body. The functions declared inside it have
// returns of their own.
function givesValue(tokens: PhpToken[], start: number): boolean {
  const body = bodyAt(tokens, start)
  if (!body) return true
  const own = tokens.map((token, index) => ({index, type: token.type})).filter(({index}) => inside([body], index))
  const nested = own.filter(({type}) => type === 'T_FUNCTION').flatMap(({index}) => bodyAt(tokens, index) ?? [])
  const blocks = own.filter(({type}) => type === '{').map(({index}) => ({end: listAt(tokens, index).end, start: index}))

  return own
    .filter(({index}) => !inside(nested, index))
    .some(({index, type}) => {
      if (type === 'T_RETURN') return ![';', 'T_CLOSE_TAG'].includes(tokens[index + 1]?.type ?? '')
      if (type === 'T_EXIT' || type === 'T_THROW') return !inside(blocks, index)
      return type === 'T_YIELD' || type === 'T_YIELD_FROM'
    })
}

// A filter that prints its result, or forgets it: WordPress goes on with null, so the title, the
// content or the price it was given disappears from the page. No linter sees it.
export function emptyFilterWarnings(filename: string, content: string): string[] {
  const tokens = tokensOf(content)
  const names = importsIn(tokens)
  return attributes(tokens).flatMap(({args, end, name}) => {
    if (resolveName(name, names).toLowerCase() !== String.raw`loopress\hooks\attribute\filter`) return []
    const start = tokens.findIndex((token, index) => index > end && token.type === 'T_FUNCTION')
    if (start === -1 || givesValue(tokens, start)) return []
    const hook = stringArg(args, 'hook', 0)
    const on = hook === undefined ? '' : ` on '${hook}'`
    return [
      `hooks/${filename}.php: ${methodAfter(tokens, end)}() is a filter${on} but returns nothing, so WordPress loses the value it filters. Return the value, or use #[Action] if there is none.`,
    ]
  })
}

const ROUTE_VERBS = new Set(['delete', 'get', 'patch', 'post', 'put'])

function classesOf(statements: PhpStatement[]): Array<Extract<PhpStatement, {kind: 'class'}>> {
  return statements.flatMap((statement) => {
    if (statement.kind === 'namespace') return classesOf(statement.children)
    return statement.kind === 'class' ? [statement] : []
  })
}

// A route method nobody said who can call: only administrators can, which looks like a broken
// feature to everyone else. A class that extends another or uses a trait may get its permission()
// from there, which this file cannot tell.
export function routePermissionWarnings(filename: string, content: string): string[] {
  const tokens = phpTokens(content)
  if (tokens === undefined) return []
  let statements: PhpStatement[]
  try {
    statements = parsePhp(content)
  } catch {
    return [] // the tokenizer reads more than the parser: the site checks the file on push
  }

  const names = importsIn(tokens)
  const declares = (groups: Array<{attrs: Array<{name: string}>}>): boolean =>
    groups.some(({attrs}) => attrs.some(({name}) => lastSegment(resolveName(name, names)).toLowerCase() === 'permission'))

  return classesOf(statements).flatMap((declared) => {
    const methods = declared.body.filter((member) => member.kind === 'method').filter(({visibility}) => visibility === '' || visibility === 'public')
    const inherits = declared.extends !== null || declared.body.some(({kind}) => kind === 'traituse')
    if (inherits || declares(declared.attrGroups) || methods.some(({name}) => name.name.toLowerCase() === 'permission')) return []
    return methods
      .filter(({attrGroups, name}) => ROUTE_VERBS.has(name.name.toLowerCase()) && !declares(attrGroups))
      .map(
        ({name}) =>
          `routes/${filename}.php: ${name.name}() does not say who can call it, so only administrators can. Add #[Permission(public: true)] or #[Permission(capability: 'edit_posts')], or #[Permission(capability: 'manage_options')] to keep it as it is.`,
      )
  })
}
