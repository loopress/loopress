import {isRecord} from '../../utils/narrow.js'
import {parsePhp, type PhpNode, type PhpStatement, type PhpToken, phpTokens} from '../../utils/php-source.js'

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

const isNode = (value: unknown): value is PhpNode => isRecord(value) && typeof value.kind === 'string'

const nodesIn = (value: unknown): PhpNode[] => (Array.isArray(value) ? value : [value]).filter((item) => isNode(item))

// What has a `return` or a `yield` of its own.
const OWN_SCOPE = new Set(['arrowfunc', 'class', 'closure', 'function'])

// Whether a `return` with a value or a `yield` stands anywhere in `node`.
function returnsValue(node: PhpNode): boolean {
  if (OWN_SCOPE.has(node.kind)) return false
  if (node.kind === 'yield' || node.kind === 'yieldfrom' || (node.kind === 'return' && node.expr !== null)) return true
  return Object.values(node).some((value) => nodesIn(value).some((child) => returnsValue(child)))
}

// Whether every way through these statements throws or exits.
function alwaysStops(value: unknown): boolean {
  return nodesIn(value).some((node) => {
    switch (node.kind) {
      case 'block': {
        return alwaysStops(node.children)
      }

      case 'exit':
      case 'throw': {
        return true
      }

      case 'expressionstatement': {
        return alwaysStops(node.expression)
      }

      case 'if': {
        return alwaysStops(node.body) && alwaysStops(node.alternate)
      }

      case 'try': {
        return alwaysStops(node.always) || (alwaysStops(node.body) && nodesIn(node.catches).every(({body}) => alwaysStops(body)))
      }

      default: {
        return false
      }
    }
  })
}

// The hook an attribute names, `on 'the_title'`, when it is written as a plain string.
function onHook(args: unknown): string {
  const [first] = nodesIn(args)
  const named = nodesIn(args).find(({kind, name}) => kind === 'namedargument' && name === 'hook')?.value
  const hook = named ?? first
  return isNode(hook) && hook.kind === 'string' && typeof hook.value === 'string' ? ` on '${hook.value}'` : ''
}

// A filter that prints its result, or forgets it: WordPress goes on with null, so the title, the
// content or the price it was given disappears from the page. No linter sees it.
export function emptyFilterWarnings(filename: string, content: string): string[] {
  const names = importsIn(tokensOf(content))
  return classesOf(statementsOf(content))
    .flatMap(({body}) => body.filter((member) => member.kind === 'method'))
    .flatMap(({attrGroups, body, name}) => {
      if (body === null || returnsValue(body) || alwaysStops(body)) return []
      return attrGroups
        .flatMap(({attrs}) => attrs)
        .filter((attribute) => resolveName(attribute.name, names).toLowerCase() === String.raw`loopress\hooks\attribute\filter`)
        .map(
          ({args}) =>
            `hooks/${filename}.php: ${name.name}() is a filter${onHook(args)} but returns nothing, so WordPress loses the value it filters. Return the value, or use #[Action] if there is none.`,
        )
    })
}

const ROUTE_VERBS = new Set(['delete', 'get', 'patch', 'post', 'put'])

// None when the parser cannot read the file, it reads less than the tokenizer: the site checks it on push.
function statementsOf(content: string): PhpStatement[] {
  try {
    return parsePhp(content)
  } catch {
    return []
  }
}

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
  const names = importsIn(tokens)
  const declares = (groups: Array<{attrs: Array<{name: string}>}>): boolean =>
    groups.some(({attrs}) => attrs.some(({name}) => resolveName(name, names).toLowerCase() === String.raw`loopress\api\attribute\permission`))

  return classesOf(statementsOf(content)).flatMap((declared) => {
    const methods = declared.body.filter((member) => member.kind === 'method').filter(({visibility}) => visibility === '' || visibility === 'public')
    const inherits = declared.extends !== null || declared.body.some(({kind}) => kind === 'traituse')
    if (inherits || declares(declared.attrGroups) || methods.some(({name}) => name.name.toLowerCase() === 'permission')) return []
    return methods
      .filter(({attrGroups, name}) => ROUTE_VERBS.has(name.name.toLowerCase()) && !declares(attrGroups))
      .map(
        ({name}) =>
          `routes/${filename}.php: ${name.name}() does not say who can call it, so only administrators can. Add #[Permission(public: true)] or #[Permission(capability: 'edit_posts')], or #[Permission(capability: 'manage_options')] to keep it as it is, with \`use Loopress\\Api\\Attribute\\Permission;\` above the class.`,
      )
  })
}
