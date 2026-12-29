import {isRecord} from '../../utils/narrow.js'
import {nearKey} from '../../utils/unknown-keys.js'

export const FORM_ENDPOINT = 'loopress/v1/forms'

export function formEndpoint(id: number): string {
  return `${FORM_ENDPOINT}/${id}`
}

// Deliberately loose, same reasoning as getAcfKey in resources/acf/format.ts: a form plugin's own data
// format (WPForms today: fields, settings, notifications, confirmations, providers, meta; other
// WordPress form plugins may be supported later, same shape as resources/snippet/format.ts's Code
// Snippets/WPCode split) is large, deeply nested, and versioned by whichever plugin release
// wrote it. We only need `id` for filenames/identity and `settings.form_title` for display
// (the field WPForms itself uses; a future provider may differ), everything else round-trips
// through pull/push untouched.
//
// `RemoteForm` describes the one extra field `GET /forms/{id}` and `PUT /forms/{id}` add on top
// of that same loosely-typed shape: an opaque content hash of the form's current state (mirrors
// RemoteOption.revision in resources/option/format.ts, #234's form equivalent), only ever compared for
// equality by `form push`'s conditional-write precondition. Never persisted locally, same as
// RemoteOption.revision: a local file describes the desired state, not remote bookkeeping.
export type RemoteForm = Record<string, unknown> & {
  revision: string
}

export function getFormId(data: Record<string, unknown>): null | number {
  const id = Number(data.id)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export function getFormTitle(data: Record<string, unknown>): string {
  const title = isRecord(data.settings) ? data.settings.form_title : undefined
  return typeof title === 'string' && title.trim() !== '' ? title : '(untitled)'
}

// The format is the form plugin's, which has keys of its own: only a near miss of the two keys
// that hold the form itself is worth a word (`feilds` would push a form without fields).
export function formKeysWarning(data: Record<string, unknown>): string | undefined {
  const typos = Object.keys(data).flatMap((key) => {
    const near = nearKey(key, ['fields', 'settings'])
    return near && near !== key && !Object.hasOwn(data, near) ? [`"${key}" (did you mean "${near}"?)`] : []
  })
  return typos.length > 0 ? `unknown key(s) ${typos.join(', ')}` : undefined
}

// Mirrors SyncSanitizer::stripActiveContent (wordpress-plugin/src/Shared/RestApi/SyncSanitizer.php):
// the plugin strips these from every string of a pushed form, since WPForms renders them on the
// public form. Kept here so `form diff` shows what a push would remove and `form push` refuses
// before writing (the plugin refuses too, this is the early and readable copy of that check).
const BLOCKS = /<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu
const STRAY_TAGS = /<\/?(?:script|style)\b[^>]*>/giu
const HANDLERS = /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/giu
const SCHEMES = /(=\s*(?:["']\s*)?)(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/giu

// What the plugin stores, one pass like it. Never rendered by the CLI, only compared and listed:
// built from match ranges, not `replace()`, since it is no sanitizer of its own.
export function stripActiveContent(value: string): string {
  let result = value
  for (const pattern of [BLOCKS, STRAY_TAGS, HANDLERS, SCHEMES]) result = withoutMatches(result, pattern)
  return result
}

// `value` with each match of `pattern` cut out, keeping its first capture group when it has one
// (the `=` before a `javascript:` scheme).
function withoutMatches(value: string, pattern: RegExp): string {
  let result = ''
  let from = 0
  for (const match of value.matchAll(pattern)) {
    const kept = pattern === SCHEMES ? (match[1] ?? '') : ''
    result += value.slice(from, match.index) + kept
    from = match.index + match[0].length
  }

  return result + value.slice(from)
}

// The pieces stripActiveContent() removes, each cut to 60 characters, for a readable refusal.
function activeParts(value: string): string[] {
  const parts: string[] = []
  let rest = value
  for (const pattern of [BLOCKS, STRAY_TAGS, HANDLERS, SCHEMES]) {
    for (const [match] of rest.matchAll(pattern)) {
      const part = match.trim()
      parts.push(part.length > 60 ? `${part.slice(0, 57)}...` : part)
    }

    rest = withoutMatches(rest, pattern)
  }

  return parts
}

// Notifications and confirmations are only written with --allow-notifications: without it the
// site keeps its own, so their strings are never sanitized.
function isKeptBySite(path: string[], allowNotifications: boolean): boolean {
  return !allowNotifications && path.length === 2 && path[0] === 'settings' && (path[1] === 'notifications' || path[1] === 'confirmations')
}

// Calls `visit` on every string of a form the site would sanitize, with its path.
function eachSanitizedString(value: unknown, path: string[], allowNotifications: boolean, visit: (text: string, path: string[]) => void): void {
  if (typeof value === 'string') {
    visit(value, path)
    return
  }

  if (isKeptBySite(path, allowNotifications)) return
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) eachSanitizedString(item, [...path, key], allowNotifications, visit)
  }
}

// What the plugin stores for a pushed form: every string with its active content stripped.
export function sanitizeForm(data: Record<string, unknown>, allowNotifications = false): Record<string, unknown> {
  const result = structuredClone(data)
  eachSanitizedString(data, [], allowNotifications, (text, path) => {
    const stripped = stripActiveContent(text)
    if (stripped === text) return
    let parent: unknown = result
    for (const key of path.slice(0, -1)) parent = isRecord(parent) ? parent[key] : undefined
    if (isRecord(parent)) parent[path.at(-1) ?? ''] = stripped
  })
  return result
}

export type StrippedString = {path: string; removed: string[]}

// Each string a push would change, by its dotted path in the form (`fields.3.code`), with the
// active content it would lose.
export function strippedStrings(data: Record<string, unknown>, allowNotifications = false): StrippedString[] {
  const found: StrippedString[] = []
  eachSanitizedString(data, [], allowNotifications, (text, path) => {
    if (stripActiveContent(text) !== text) found.push({path: path.join('.'), removed: activeParts(text)})
  })
  return found
}

export function formatStrippedStrings(title: string, stripped: StrippedString[]): string {
  const lines = stripped.map(({path, removed}) => `  ${path}: ${removed.join(', ')}`)
  return `the site would strip active content from "${title}" (WPForms renders it on the public form):\n${lines.join('\n')}`
}
