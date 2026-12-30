import {z} from 'zod'

import {isRecord} from '../../utils/narrow.js'
import {describeKeys, unknownKeys} from '../../utils/unknown-keys.js'

export const OPTIONS_ENDPOINT = 'loopress/v1/options'

// `refs` asks WordPress to return the declared post references as paths (see OptionRefs).
export function optionEndpoint(name: string, refs?: OptionRefs): string {
  const endpoint = `${OPTIONS_ENDPOINT}/${encodeURIComponent(name)}`
  return refs && Object.keys(refs).length > 0 ? `${endpoint}?refs=${encodeURIComponent(JSON.stringify(refs))}` : endpoint
}

// Mirrors OptionsService::RESERVED_NAMES on the WordPress side (the actual, unbypassable
// enforcement lives there). Checked here too so `option add` fails fast with a clear pointer to
// the right command, instead of a round trip just to hit the server's 409.
export const RESERVED_OPTION_NAMES = ['active_plugins', 'stylesheet', 'template'] as const

// Options WordPress core owns or regenerates itself, plus the ones OptionsService::
// DENY_WRITE_NAMES refuses server-side (behaviour-changing core options: default_role,
// users_can_register, mailserver_*, ...). Legitimate to track for visibility (`diff` still
// shows drift), but never something `push` should overwrite by default. siteurl/home in
// particular: pushing a value copied from another environment would repoint the target site's
// own URLs, potentially locking out wp-admin. Flip `readonly` in the file to push one anyway;
// for the server-denied names that then needs the `loopress_option_writable` filter too.
export const READONLY_BY_DEFAULT_OPTION_NAMES = [
  'siteurl',
  'home',
  'db_version',
  'initial_db_version',
  'cron',
  'rewrite_rules',
  'WPLANG',
  'default_role',
  'users_can_register',
  'uninstall_plugins',
  'mailserver_url',
  'mailserver_login',
  'mailserver_pass',
  'mailserver_port',
] as const

// Values of the option that hold a post ID, keyed by dot path into the value (`.` for the whole
// value), e.g. `{"purchase_page": "page"}` for EDD's settings. IDs differ between environments,
// so these travel as the post's path and WordPress resolves them again on each side
// (OptionReferences in the plugin). Like `readonly`, a local declaration: never pulled.
export type OptionRefs = Record<string, string>

export type LocalOption = {
  autoload: string
  name: string
  readonly?: boolean | undefined
  refs?: OptionRefs | undefined
  value: unknown
}

export type RemoteOption = {
  autoload: string
  name: string
  // Opaque content hash of `value`, only ever compared for equality (see `option push`'s
  // conditional-write precondition, #234). Never persisted locally: a local file describes the
  // desired state, not remote bookkeeping, and diffing ignores it the same way (see
  // state.ts's optionStateProvider, which reads this field but doesn't keep it).
  revision: string
  value: unknown
}

// `theme_mods_<theme>` holds the id of the site's Additional CSS post, which means nothing on
// another site: never kept in a file, compared or sent. The plugin enforces it on write
// (OptionsService), this covers older files and older plugins.
export function withoutSiteOnlyKeys(name: string, value: unknown): unknown {
  // ASCII case only, like the plugin's stripos: a `/iu` regex also takes `ſ` for `s`.
  if (!name.toLowerCase().startsWith('theme_mods_') || !isRecord(value)) return value

  const rest = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'custom_css_post_id'))
  // PHP sends an array keyed 0 to n-1 (or empty) as a JSON array: theme_mods often holds a `0`.
  // Also without the site-only key: PHP keeps insertion order, so `{"1":…,"0":…}` arrives as an object.
  return Object.keys(rest).every((key, index) => key === String(index)) ? Object.values(rest) : rest
}

// What `option add` and `option pull` write: the same fields in the same order, so a pull right
// after an add or a push leaves the file as it is. `revision` is never kept (see RemoteOption).
export function toLocalOption(remote: RemoteOption, readonly: boolean | undefined, refs: OptionRefs | undefined): LocalOption {
  return {autoload: remote.autoload, name: remote.name, readonly, value: withoutSiteOnlyKeys(remote.name, remote.value), ...(refs && {refs})}
}

// GET /options row shape: discovery only, never a value (see OptionsController). `core` is a
// certain fact (matched against WordPress's own install-time defaults); `guess` is a best-effort,
// possibly-wrong hint (an active plugin's slug whose prefix happens to match, or a source-scan
// hit, always run), always null once `core` is true. `confirmed` is only meaningful when `guess`
// is set: true means the guessed plugin's own source really does reference the name (a real scan
// hit), still not proof of ownership the way `core` is, but stronger than an unconfirmed naming
// match. `pluginName` is a plain lookup of `guess` (the slug) against that plugin's own declared
// Name header, purely a label, it carries no confidence of its own; null whenever `guess` is.
export type ListedOption = {
  autoload: string
  confirmed: boolean
  core: boolean
  guess: null | string
  name: string
  pluginName: null | string
}

export function isReservedOptionName(name: string): boolean {
  return (RESERVED_OPTION_NAMES as readonly string[]).includes(name)
}

export function defaultReadonlyFor(name: string): boolean {
  return (READONLY_BY_DEFAULT_OPTION_NAMES as readonly string[]).includes(name)
}

// Core options whose whole value is a page ID: tracked as a page path, so they point at the right
// page on every environment instead of carrying one site's raw ID.
const PAGE_POINTER_OPTION_NAMES = ['page_on_front', 'page_for_posts', 'wp_page_for_privacy_policy'] as const

export function defaultRefsFor(name: string): OptionRefs | undefined {
  return (PAGE_POINTER_OPTION_NAMES as readonly string[]).includes(name) ? {'.': 'page'} : undefined
}

// Windows refuses these device names as a file name, with or without an extension (`NUL.json`).
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/iu

export function isWindowsReservedName(name: string): boolean {
  return WINDOWS_RESERVED_NAME.test(name.split('.', 1)[0]?.trimEnd() ?? '')
}

function reservedNameMessage(name: string): string {
  return `Option name "${name}" is a reserved Windows file name (CON, PRN, AUX, NUL, COM1-COM9, LPT1-LPT9) and cannot be tracked as ${name}.json`
}

export function optionFileName(name: string): string {
  if (isWindowsReservedName(name)) throw new Error(reservedNameMessage(name))

  return `${name}.json`
}

// Splits tracked options into what `push` may write and what it must skip: readonly is a local
// policy flag (see READONLY_BY_DEFAULT_OPTION_NAMES), never something WordPress itself enforces.
export function partitionByReadonly(tracked: LocalOption[]): {skipped: LocalOption[]; writable: LocalOption[]} {
  const writable: LocalOption[] = []
  const skipped: LocalOption[] = []
  for (const option of tracked) (option.readonly ? skipped : writable).push(option)

  return {skipped, writable}
}

// The snapshot payload of the options: the refs each value was read with, so a rollback reads and
// writes it the same way. PHP sends an empty object back as `[]`.
const OPTION_REFS = z.record(z.string(), z.string())
const REFS_BY_OPTION = z.record(z.string(), OPTION_REFS)
const SNAPSHOT_PAYLOAD = z.object({
  refs: z.preprocess((refs) => (Array.isArray(refs) && refs.length === 0 ? {} : refs), REFS_BY_OPTION),
})

export function snapshotRefs(payload: Record<string, unknown> | undefined): Map<string, OptionRefs> {
  return new Map(payload ? Object.entries(SNAPSHOT_PAYLOAD.parse(payload).refs) : [])
}

const REFS_ERROR = '"refs" must map a value path to a post type, e.g. {"purchase_page": "page"}'

const OPTION_KEYS = ['autoload', 'name', 'readonly', 'refs', 'value']

// Each check's message is the error thrown for it, the first failing one wins. Loose: the keys are
// checked by parseLocalOption() itself.
const LOCAL_OPTION = z.looseObject(
  {
    name: z
      .string('missing a "name" string')
      .min(1, 'missing a "name" string')
      .refine((name) => !isWindowsReservedName(name), {error: (issue) => reservedNameMessage(String(issue.input))}),
    autoload: z.string('missing an "autoload" string'),
    // `value` itself is deliberately untyped (a WP option can hold any JSON-safe value, including
    // null); only the key's presence is checked, so a hand-edited file that dropped it entirely is
    // rejected here rather than silently pushing an `undefined` value to WordPress.
    value: z.custom<unknown>((value) => value !== undefined, 'missing a "value" field'),
    refs: z.record(z.string().min(1, REFS_ERROR), z.string(REFS_ERROR).min(1, REFS_ERROR), REFS_ERROR).optional(),
  },
  'not a JSON object',
)

export function parseLocalOption(raw: string): LocalOption {
  const data: unknown = JSON.parse(raw)
  // Before the shape: a misspelled "value" is better named than reported missing. A misspelled
  // "readonly" would otherwise push an option its author meant to protect.
  const unknown = isRecord(data) && !Array.isArray(data) ? unknownKeys(data, OPTION_KEYS) : []
  if (unknown.length > 0) throw new TypeError(`unknown key(s) ${describeKeys(unknown, OPTION_KEYS)}`)

  const result = LOCAL_OPTION.safeParse(data)
  if (!result.success) throw new TypeError(result.error.issues[0]?.message)

  return {...result.data, value: withoutSiteOnlyKeys(result.data.name, result.data.value)}
}

// Double quotes read the same in POSIX shells, PowerShell and cmd (which ignores single ones).
// A path holding a character they expand is single quoted, in the syntax of the platform's shell.
export function quotePath(path: string, platform: NodeJS.Platform = process.platform): string {
  if (/^[\w./-]+$/u.test(path)) return path
  if (!/["$`!%]/u.test(path)) return `"${path}"`
  const apostrophe = platform === 'win32' ? "''" : String.raw`'\''`
  const escaped = path.replaceAll("'", () => apostrophe)
  return `'${escaped}'`
}

// Said wherever a tracked option the site refuses to hand out is left out.
export function protectedOptionWarning(name: string, reason: string, dir: string): string {
  // Always named: the command may have read another directory than the configured one.
  return `${name}: ${reason} Left out, the other options are not affected. To stop tracking it: \`lps option rm ${name} --local-only --path ${quotePath(dir)}\`. If Git already holds the key, replace it at the provider: deleting the file does not remove it from the history.`
}
