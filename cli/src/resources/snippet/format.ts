import type {LoopressSnippetMetadata} from '../../types/snippet.generated.js'

import {isOneOf} from '../../utils/narrow.js'

export const SNIPPETS_ENDPOINT = 'loopress/v1/snippets'

export type SnippetType = 'css' | 'html' | 'js' | 'php' | 'text'
export type SnippetInsertMethod = 'auto' | 'shortcode'

// 'everywhere' | 'frontend' | 'admin' | 'once' only make sense for PHP snippets; 'header' |
// 'body' | 'footer' are universal site-wide placements. The WordPress plugin (WPCode or Code
// Snippets, whichever is active) translates these to its own backend-specific vocabulary.
export type SnippetLocation = 'admin' | 'body' | 'everywhere' | 'footer' | 'frontend' | 'header' | 'once'

export type NormalizedSnippet = {
  active: boolean
  code: string
  description: string
  id: number
  insertMethod: SnippetInsertMethod
  location: SnippetLocation
  name: string
  priority: number
  // Opaque content hash of every field an update can change, only ever compared for equality
  // (see `snippet push`'s conditional-write precondition, #234). Present only on a single-
  // snippet GET/POST/PUT response, never on the `loopress/v1/snippets` list, and never persisted
  // locally: a local snippet file describes the desired state, not remote bookkeeping.
  revision?: string | undefined
  shortcodeAttributes: string[]
  tags: string[]
  type: SnippetType
}

// Coerces server JSON that should be a string but, being unknown, could in principle be an
// object; a plain String() on that would print "[object Object]" instead of falling back.
function coerceString(value: unknown, fallback = ''): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback
}

export function parseType(raw: unknown): null | SnippetType {
  const valid: SnippetType[] = ['css', 'html', 'js', 'php', 'text']
  const value = coerceString(raw).toLowerCase()
  return isOneOf(valid, value) ? value : null
}

const VALID_LOCATIONS = new Set<SnippetLocation>(['admin', 'body', 'everywhere', 'footer', 'frontend', 'header', 'once'])

export function parseLocation(raw: unknown): null | SnippetLocation {
  const value = coerceString(raw).toLowerCase()
  return isOneOf(VALID_LOCATIONS, value) ? value : null
}

// A location the snippet plugin has but Loopress can't express (WPCode's "before content", its
// WooCommerce hooks...), which the plugin reports as is. Such a snippet is left out of a pull and
// of a diff: written to disk as the type's default location, the next push would move it there.
export function unsupportedLocation(raw: Record<string, unknown>): null | string {
  return typeof raw.location === 'string' && raw.location !== '' && parseLocation(raw.location) === null ? raw.location : null
}

export function parseInsertMethod(raw: unknown): null | SnippetInsertMethod {
  return raw === 'auto' || raw === 'shortcode' ? raw : null
}

const SIDECAR_KEYS = new Set([
  '$schema',
  'active',
  'description',
  'id',
  'insertMethod',
  'location',
  'name',
  'priority',
  'shortcodeAttributes',
  'tags',
  'type',
])

const isStringArray = (value: unknown): boolean => Array.isArray(value) && value.every((item) => typeof item === 'string')

// A sidecar key misspelled ("actve") or of the wrong type ("active": "0") must never push as a
// default: the snippet is refused instead. Every key a pull writes is known here.
export function snippetSidecarProblem(meta: Record<string, unknown>): null | string {
  const unknown = Object.keys(meta).filter((key) => !SIDECAR_KEYS.has(key))
  if (unknown.length > 0) {
    const names = unknown.map((key) => JSON.stringify(key)).join(', ')
    const known = [...SIDECAR_KEYS].filter((key) => key !== '$schema').join(', ')
    return `unknown ${unknown.length === 1 ? 'key' : 'keys'}: ${names} (known: ${known})`
  }

  const checks: Array<[string, (value: unknown) => boolean, string]> = [
    ['$schema', (value) => typeof value === 'string', 'a string'],
    ['active', (value) => typeof value === 'boolean', 'true or false'],
    ['description', (value) => typeof value === 'string', 'a string'],
    ['id', (value) => Number.isSafeInteger(value), 'an integer'],
    ['insertMethod', (value) => parseInsertMethod(value) !== null, 'one of auto, shortcode'],
    ['location', (value) => typeof value === 'string' && parseLocation(value) !== null, `one of ${[...VALID_LOCATIONS].join(', ')}`],
    ['name', (value) => typeof value === 'string', 'a string'],
    ['priority', (value) => typeof value === 'number' && Number.isFinite(value), 'a number'],
    ['shortcodeAttributes', isStringArray, 'an array of strings'],
    ['tags', isStringArray, 'an array of strings'],
    ['type', (value) => typeof value === 'string' && parseType(value) !== null, 'one of css, html, js, php, text'],
  ]
  for (const [key, valid, expected] of checks) {
    if (meta[key] !== undefined && !valid(meta[key])) return `"${key}": ${JSON.stringify(meta[key])} must be ${expected}`
  }

  return null
}

// The sensible default placement for a freshly pushed snippet that doesn't specify a location.
// `snippetPlugin`: the site's snippet plugin, when known. Code Snippets places CSS on the frontend
// or in wp-admin, and refuses `header`.
export function defaultLocationForType(type: SnippetType, snippetPlugin?: null | string): SnippetLocation {
  switch (type) {
    case 'css': {
      return snippetPlugin === 'code-snippets' ? 'frontend' : 'header'
    }

    case 'html':
    case 'js':
    case 'text': {
      return 'footer'
    }

    case 'php': {
      return 'everywhere'
    }
  }
}

function resolvePriority(raw: unknown): number {
  const value = Number(raw)
  return Number.isFinite(value) ? value : 10
}

// Snippet files on disk keep the <?php opening tag so they're valid, syntax-highlighted PHP files.
// The WordPress plugin stores just the executable body, so it's stripped before push and restored
// on pull (see buildSnippetFile below).
export function stripPhpOpeningTag(code: string): string {
  return code.replace(/^<\?php\s*/iu, '')
}

export function buildSnippetFile(snippet: NormalizedSnippet): string {
  if (snippet.type === 'php' && !snippet.code.trimStart().startsWith('<?')) {
    return `<?php\n\n${snippet.code}`
  }

  return snippet.code
}

// The keys of a sidecar that come from no site: `$schema`, or one the CLI doesn't know.
export function handWrittenKeys(meta: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(meta).filter(([key]) => key === '$schema' || !SIDECAR_KEYS.has(key)))
}

// The sidecar both a pull and a push write, so that one never rewrites the other's. `handWritten`:
// the handWrittenKeys() of the file it replaces, kept first.
export function buildMetaFile(snippet: NormalizedSnippet, handWritten: Record<string, unknown> = {}): string {
  const meta: LoopressSnippetMetadata = {
    id: snippet.id,
    name: snippet.name,
    type: snippet.type,
    active: snippet.active,
    location: snippet.location,
  }
  if (snippet.description !== '') meta.description = snippet.description
  if (snippet.tags.length > 0) meta.tags = snippet.tags
  if (snippet.insertMethod === 'shortcode') meta.insertMethod = snippet.insertMethod
  if (snippet.priority !== 10) meta.priority = snippet.priority
  if (snippet.shortcodeAttributes.length > 0) meta.shortcodeAttributes = snippet.shortcodeAttributes
  return JSON.stringify({...handWritten, ...meta}, null, 2) + '\n'
}

// Defensive coercion for whatever JSON the `loopress/v1/snippets` endpoint returns, in case a
// field is missing or malformed server-side.
export function normalizeSnippet(data: Record<string, unknown>): NormalizedSnippet {
  return {
    active: Boolean(data.active),
    code: coerceString(data.code),
    description: coerceString(data.description),
    id: Number(data.id),
    insertMethod: parseInsertMethod(data.insertMethod) ?? 'auto',
    location: parseLocation(data.location) ?? defaultLocationForType(parseType(data.type) ?? 'php'),
    name: coerceString(data.name),
    priority: resolvePriority(data.priority),
    revision: typeof data.revision === 'string' ? data.revision : undefined,
    shortcodeAttributes: Array.isArray(data.shortcodeAttributes) ? (data.shortcodeAttributes as unknown[]).map(String) : [],
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    type: parseType(data.type) ?? 'php',
  }
}
