import {createRequire} from 'node:module'

import {errorMessage} from './narrow.js'

// The only module that knows `php-parser`. Required on the first PHP file read, not imported: the
// commands that read none must not pay for loading it.

// `type`: PHP's own token name (`T_CLASS`), or the character itself for a punctuation token.
export type PhpToken = {text: string; type: string}

type Located = {loc: {end: {offset: number}; start: {offset: number}}}

export type PhpAttribute = Located & {args: Located[]; name: string}
export type PhpAttributeGroup = Located & {attrs: PhpAttribute[]}
export type PhpClassMember = Located & {attrGroups: PhpAttributeGroup[]; kind: 'method'; name: {name: string}; visibility: string}
export type PhpStatement =
  | (Located & {body: Array<(Located & {kind: 'property'}) | PhpClassMember>; kind: 'class'; name: {name: string}})
  | (Located & {children: PhpStatement[]; kind: 'namespace'; name: string | string[]})
  | (Located & {items: Array<{name: string}>; kind: 'usegroup'; name: null | string})
  | (Located & {kind: 'declare'})

type Engine = {
  parseCode: (source: string) => {children: PhpStatement[]}
  tokenGetAll: (source: string) => Array<[string, string, number] | string>
}

const TRIVIA = new Set(['T_COMMENT', 'T_DOC_COMMENT', 'T_WHITESPACE'])

const require = createRequire(import.meta.url)

// A new engine each time: it keeps the state of the last file it read.
function engine(): Engine {
  const {Engine: PhpEngine} = require('php-parser') as {Engine: new (options: Record<string, unknown>) => Engine}
  return new PhpEngine({ast: {withPositions: true}, parser: {suppressErrors: false, version: '8.5'}})
}

type Read = {problem?: string; source: string; tokens?: PhpToken[]}

function read(source: string): Read {
  try {
    const tokens = engine()
      .tokenGetAll(source)
      .map((token) => (typeof token === 'string' ? {text: token, type: token} : {text: token[1], type: token[0]}))
      .filter((token) => !TRIVIA.has(token.type))
    return {source, tokens}
  } catch (error) {
    return {problem: errorMessage(error), source}
  }
}

let last: Read | undefined

// Several checks read the same file in a row: its tokens are kept until the next one.
function readOnce(source: string): Read {
  if (last?.source !== source) last = read(source)
  return last
}

// The tokens of a PHP file without its comments and whitespace, undefined when it cannot be read:
// this tokenizer can be behind PHP, so that is never an error of the file.
export function phpTokens(source: string): PhpToken[] | undefined {
  return readOnce(source).tokens
}

// What `validate` and `push` say of a file phpTokens() cannot read, whose checks are all skipped.
export function unreadablePhpWarnings(filename: string, source: string): string[] {
  const {problem} = readOnce(source)
  return problem === undefined ? [] : [`${filename}.php could not be checked locally (${problem}): the site checks it on push.`]
}

// The statements of a PHP file, each with its position in the source. Throws when it cannot be read.
export function parsePhp(source: string): PhpStatement[] {
  try {
    return engine().parseCode(source).children
  } catch (error) {
    throw new Error(`cannot be read as PHP (${errorMessage(error)})`, {cause: error})
  }
}
