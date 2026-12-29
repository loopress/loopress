import {type PhpToken, phpTokens} from './php-source.js'

// Port of the plugin's ClassScanner::firstTopLevelSideEffect(): the first statement at the top
// level (brace depth 0) that would run when the file is loaded, or null when the file only
// declares things. The server rejects such a file at push ("code outside the class"); checking
// it here lets `lps validate` catch it first, a hand-written ABSPATH guard included (the plugin
// adds its own). A file whose tokens cannot be read passes both checks: the site decides.
const ALLOWED = new Set([
  'T_ABSTRACT',
  'T_CLASS',
  'T_CONST',
  'T_DECLARE',
  'T_ENUM',
  'T_FINAL',
  'T_INTERFACE',
  'T_NAMESPACE',
  'T_READ_ONLY',
  'T_TRAIT',
  'T_USE',
])
const STRING_START = new Set(['"', 'T_CONSTANT_ENCAPSED_STRING', 'T_START_HEREDOC'])
const OPEN_TAG = /<\?php\b/iu
// One run of whitespace or one comment, for the files that have no tokens.
const SKIPPED = [/^\s+/u, /^(?:\/\/|#(?!\[))[^\r\n]*[\r\n]/u, /^\/\*(?:[^*]|\*(?!\/))*\*\//u]
const STRICT_TYPES = /^declare\s*\(\s*strict_types\s*=\s*1\s*\)\s*;/iu

// `depth`: open class/function bodies (the code in them runs only when called). A bracketed
// namespace's braces don't count, the statements in `namespace App { ... }` are top level too,
// so `braces` remembers which kind each open brace is (true: a namespace's). `declareHeader`:
// inside `declare(...)`, which may only end with ';': a declare block's body runs at load time.
type State = {atStart: boolean; attribute: number; braces: boolean[]; declareHeader: boolean; depth: number; namespaceHeader: boolean}

// Returns a short description of the offending token, for the error message.
export function firstTopLevelSideEffect(content: string): null | string {
  if (content.search(OPEN_TAG) !== 0) return 'inline HTML before <?php'

  const state: State = {atStart: true, attribute: 0, braces: [], declareHeader: false, depth: 0, namespaceHeader: false}
  for (const token of phpTokens(content) ?? []) {
    const found = step(state, token)
    if (found !== null) return found
  }

  return null
}

// True when the file's first statement is `declare(strict_types=1);` (PHP refuses it anywhere
// else). A count of the text alone would also accept one that only sits in a comment.
export function startsWithStrictTypes(content: string): boolean {
  if (content.search(OPEN_TAG) !== 0) return false
  const tokens = phpTokens(content)
  if (tokens === undefined) return STRICT_TYPES.test(afterComments(content.slice('<?php'.length)))
  // The first token is the opening tag.
  return tokens.slice(1, 8).map((token) => token.text.toLowerCase()).join('') === 'declare(strict_types=1);'
}

function skippedLength(code: string): number {
  return SKIPPED.map((pattern) => pattern.exec(code)?.[0].length ?? 0).find((length) => length > 0) ?? 0
}

function afterComments(code: string): string {
  let rest = code
  for (let length = skippedLength(rest); length > 0; length = skippedLength(rest)) rest = rest.slice(length)
  return rest
}

// Advances the brace depth and "a statement starts here" flag past one token; returns the token
// when it starts a top-level statement that isn't a declaration.
function step(state: State, token: PhpToken): null | string {
  // A template inside a class or function body (`?> <p>...</p> <?php`) only runs when it is called.
  if (token.type === 'T_INLINE_HTML' || token.type === 'T_OPEN_TAG_WITH_ECHO') return state.depth > 0 ? null : 'inline HTML after ?>'
  if (state.attribute > 0 || token.type === 'T_ATTRIBUTE') return skipAttribute(state, token)
  if (opensDeclareBlock(state, token)) return 'declare block'

  const statementStart = state.depth === 0 && state.atStart
  switch (token.type) {
    case ';':
    case 'T_CLOSE_TAG':
    case 'T_OPEN_TAG': {
      if (state.depth === 0) {
        state.atStart = true
        state.declareHeader = false
        state.namespaceHeader = false
      }

      return null
    }

    // The first two open a `{$x}` or `${x}` in a string, which a plain '}' closes.
    case 'T_CURLY_OPEN':
    case 'T_DOLLAR_OPEN_CURLY_BRACES':
    case '{': {
      return openBrace(state, statementStart)
    }

    case '}': {
      if (state.braces.pop() !== true) state.depth = Math.max(0, state.depth - 1)
      if (state.depth === 0) state.atStart = true
      return null
    }

    default: {
      if (!statementStart) return null
      return startStatement(state, token)
    }
  }
}

function startStatement(state: State, token: PhpToken): null | string {
  state.atStart = false
  state.namespaceHeader = token.type === 'T_NAMESPACE'
  state.declareHeader = token.type === 'T_DECLARE'
  if (ALLOWED.has(token.type)) return null
  return STRING_START.has(token.type) ? 'a string' : token.text
}

// `declare(ticks=1) { ... }` and `declare(ticks=1): ... enddeclare;` run their body at load time.
function opensDeclareBlock(state: State, token: PhpToken): boolean {
  return state.declareHeader && (token.type === '{' || token.type === ':')
}

// An attribute (`#[Attr(...)]`) only decorates what follows it, so the statement still starts
// after its closing `]`: `#[Attr] foo();` must report `foo`.
function skipAttribute(state: State, token: PhpToken): null {
  if (token.type === 'T_ATTRIBUTE' || token.type === '[') state.attribute += 1
  else if (token.type === ']') state.attribute -= 1
  return null
}

function openBrace(state: State, statementStart: boolean): null | string {
  if (state.namespaceHeader) {
    state.namespaceHeader = false
    state.braces.push(true)
    state.atStart = true
    return null
  }

  // A '{' starting a statement is a bare block, its body runs at load time.
  if (statementStart) return '{'
  state.braces.push(false)
  state.depth += 1
  return null
}
