import {resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import type {WpClient} from '../../adapters/wordpress/wp-client.js'

import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {getCapabilities} from '../../adapters/wordpress/capabilities.js'
import {isRecord} from '../../utils/narrow.js'

// Global Styles are the user's customizations from the Site Editor's "Styles" screen (colors,
// typography, spacing), stored by WordPress core in a `wp_global_styles` post, one per theme.
// This is separate from the theme's own theme.json file, which lives in the theme's repo and is
// out of scope here. Only block themes (Full Site Editing) have a Styles screen at all.

export const THEME_STYLES_FILE_SUFFIX = '-global-styles.json'

export function themeStylesFileName(stylesheet: string): string {
  return `${stylesheet}${THEME_STYLES_FILE_SUFFIX}`
}

export function globalStylesEndpoint(id: number): string {
  return `wp/v2/global-styles/${id}`
}

export type WpThemeSupportInfo = {
  _links?: Record<string, Array<{href: string}>>
  status: 'active' | 'inactive'
  stylesheet: string
  template?: string
  theme_supports?: Record<string, unknown>
}

// Appended to the parent's stylesheet by the plugin's ChildThemeController.
export const CHILD_THEME_SUFFIX = '-loopress'

// The stylesheet a project's Global Styles file is named after: the parent's when the Loopress
// child is active, so the tracked file stays the same whether or not the child was activated
// (the plugin copies the parent's Global Styles into the child when activating it).
export function projectStylesheet(theme: Pick<WpThemeSupportInfo, 'stylesheet' | 'template'>): string {
  const {stylesheet, template} = theme
  return template && stylesheet === `${template}${CHILD_THEME_SUFFIX}` ? template : stylesheet
}

// The `wp/v2/themes` list item links to its theme's editable `wp_global_styles` post under this
// core-defined relation rather than exposing the id as a plain field (the same relation
// @wordpress/e2e-test-utils-playwright's `getCurrentThemeGlobalStylesPostId()` reads). The href
// itself varies with the site's permalink structure (`?rest_route=/wp/v2/global-styles/123` vs
// `/wp-json/wp/v2/global-styles/123`), so the id is pulled out with a regex rather than assumed
// to be the URL's last path segment.
const USER_GLOBAL_STYLES_REL = 'wp:user-global-styles'

export function getUserGlobalStylesId(theme: Pick<WpThemeSupportInfo, '_links'>): null | number {
  const href = theme._links?.[USER_GLOBAL_STYLES_REL]?.[0]?.href
  if (!href) return null

  const match = /\/wp\/v2\/global-styles\/(\d+)/u.exec(href)
  return match ? Number(match[1]) : null
}

// `isBlock` is the site's `wp_is_block_theme()`, the one check for every command: the
// `block-templates` theme support is also set on any classic theme with a `theme.json`.
async function getActiveTheme(wp: WpClient): Promise<WpThemeSupportInfo & {isBlock: boolean}> {
  const themes = await wp.get<WpThemeSupportInfo[]>('wp/v2/themes')
  const active = themes.find((theme) => theme.status === 'active')
  if (!active) throw new Error('Could not determine the active theme on WordPress.')
  const {theme} = await getCapabilities(wp, 'the site')
  return {...active, isBlock: theme.isBlock}
}

// The project's Global Styles files, one per theme it was pulled from. None: the project doesn't
// track them.
export async function globalStylesFiles(dir: string): Promise<string[]> {
  return (await readdirTolerant(resolve(dir))).filter((file) => file.endsWith(THEME_STYLES_FILE_SUFFIX))
}

// Why the aggregate `lps push` / `lps pull` leave Global Styles out of this run, or undefined to
// include them. Only a project that tracks them (a `*-global-styles.json` file in `dir`) on a
// site whose active theme is a block theme qualifies: unlike `lps theme style push`, a classic
// theme is no error there, the rest of the run must go on. A push also needs the active theme's
// own file, there is nothing to send otherwise.
export async function globalStylesSkipNote(wp: WpClient, dir: string, action: 'pull' | 'push'): Promise<string | undefined> {
  const files = await globalStylesFiles(dir)
  if (files.length === 0) return 'not configured, skipped'

  return activeThemeStylesNote(wp, files, action)
}

// The part of globalStylesSkipNote that needs the site: a classic theme has no Global Styles, and a
// push needs the active theme's own file. `lps theme pull` / `lps theme push` use it directly,
// where a first pull has no file yet.
export async function activeThemeStylesNote(wp: WpClient, files: string[], action: 'pull' | 'push'): Promise<string | undefined> {
  const active = await getActiveTheme(wp)
  if (!active.isBlock) return `the active theme "${active.stylesheet}" is a classic theme, skipped`
  if (action === 'push' && !files.includes(themeStylesFileName(projectStylesheet(active)))) {
    return `no file for the active theme "${projectStylesheet(active)}", skipped`
  }

  return undefined
}

// Resolves the active theme's stylesheet slug, as the project names it (see projectStylesheet),
// and the id of its editable Global Styles post in one call, failing clearly (rather than with a raw REST error later) when the active theme
// isn't a block theme: classic themes have no Styles screen and no `wp_global_styles` post at all.
export async function getActiveThemeGlobalStyles(wp: WpClient): Promise<{id: number; stylesheet: string}> {
  const active = await getActiveTheme(wp)
  if (!active.isBlock) {
    throw new Error(
      `Global Styles sync only supports block themes (Full Site Editing). The active theme "${active.stylesheet}" is a classic theme.`,
    )
  }

  const id = getUserGlobalStylesId(active)
  if (id === null) {
    throw new Error(
      `Could not resolve the editable Global Styles post for "${active.stylesheet}". Requires an admin-capable account (edit_theme_options) on WordPress 5.9+.`,
    )
  }

  return {id, stylesheet: projectStylesheet(active)}
}

export type GlobalStylesRecord = {
  settings?: Record<string, unknown>
  styles?: Record<string, unknown>
}

// The compared/stored value: `settings` and `styles` only. `id` and `_links` are WordPress
// bookkeeping, not part of the tracked configuration (a fresh install resolves to a different
// id for the same content), so they're dropped rather than becoming spurious drift.
// WordPress also rewrites two things on save, so both sides take its stored form, or a file
// pushed as is would read as drift right after its push:
// - a preset list (`palette: [...]`) is keyed by its origin, `palette: {custom: [...]}`, and
// - a `var:preset|color|base` reference becomes `var(--wp--preset--color--base)`.
export function canonicalGlobalStyles(record: {settings?: unknown; styles?: unknown}): Record<string, unknown> {
  return {settings: expandVarReferences(unwrapPresets(record.settings ?? {})), styles: expandVarReferences(record.styles ?? {})}
}

const PRESET_KEYS = new Set(['aspectRatios', 'duotone', 'fontFamilies', 'fontSizes', 'gradients', 'palette', 'presets', 'radiusSizes', 'spacingSizes'])

function unwrapPresets(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return value.map((item) => unwrapPresets(item))
  return Object.fromEntries(
    Object.entries(value).map(([key, item]: [string, unknown]) => {
      const custom = PRESET_KEYS.has(key) && isOnlyCustom(item) ? item.custom : item
      return [key, unwrapPresets(custom)]
    }),
  )
}

function isOnlyCustom(value: unknown): value is {custom: unknown[]} {
  return typeof value === 'object' && value !== null && Object.keys(value).length === 1 && Array.isArray((value as {custom?: unknown}).custom)
}

// WP_Theme_JSON::convert_custom_properties()'s rule.
function expandVarReferences(value: unknown): unknown {
  if (typeof value === 'string') return value.startsWith('var:') ? `var(--wp--${value.slice(4).replaceAll('|', '--')})` : value
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return value.map((item) => expandVarReferences(item))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandVarReferences(item)]))
}

// What a pull writes: the site's styles, with every part the file already says the same way kept as
// the file wrote it. Changing one color on the site must not turn every `var:preset|...` of the
// file into its expanded form.
export function keepFileForm(file: unknown, site: unknown, key = ''): unknown {
  const canonical = expandVarReferences(unwrapPresets({[key]: file}))
  if (isDeepStrictEqual(canonical, {[key]: site})) return file
  const items = isOnlyCustom(file) ? file.custom : file
  if (Array.isArray(items) && Array.isArray(site)) return site.map((item, index) => keepFileForm(items[index], item))
  // isRecord accepts arrays: merging one with an object would write it as {"0": ...}.
  if (Array.isArray(file) || Array.isArray(site) || !isRecord(file) || !isRecord(site)) return site
  const known = Object.keys(file).filter((name) => Object.hasOwn(site, name))
  const added = Object.keys(site).filter((name) => !Object.hasOwn(file, name))
  return Object.fromEntries([...known, ...added].map((name) => [name, keepFileForm(file[name], site[name], name)]))
}

const STYLES_FILE_KEYS = new Set(['$schema', 'settings', 'styles', 'version'])

// A misspelled key ("stlyes") must never push as empty styles, which would wipe the site's
// customizations: an unknown top-level key is refused.
export function globalStylesFileProblem(data: Record<string, unknown>): null | string {
  const unknown = Object.keys(data).filter((key) => !STYLES_FILE_KEYS.has(key))
  if (unknown.length === 0) return null
  const quoted = unknown.map((key) => `"${key}"`).join(', ')
  return `unknown ${unknown.length === 1 ? 'key' : 'keys'}: ${quoted} (a Global Styles file holds "settings" and "styles")`
}
