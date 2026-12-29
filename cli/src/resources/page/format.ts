import {type PageProblem, parseHtmlHeader, readLocalHtmlFiles, type SlugRule, titleFromSlug} from '../../adapters/files/html-files.js'
import {isOneOf} from '../../utils/narrow.js'

export const PAGES_ENDPOINT = 'loopress/v1/pages'

// Mirrored server-side in PagesController. No leading, trailing or doubled hyphen: WordPress's
// sanitize_title() would rewrite those, and the page would no longer match its file name.
export const PAGE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

const PAGE_SLUG_RULE: SlugRule = {
  message: 'the file name must be lowercase letters and digits separated by single hyphens (e.g. "legal-notice.html")',
  pattern: PAGE_SLUG_PATTERN,
}

export const PAGE_STATUSES = ['draft', 'publish'] as const
export type PageStatus = (typeof PAGE_STATUSES)[number]

// What `lps page push` sends and what PagesController hands back (plus `link`), so the two
// sides of `lps page diff` compare the exact same fields.
export type Page = {
  fullWidth: boolean
  hideTitle: boolean
  html: string
  slug: string
  status: PageStatus
  template: string
  title: string
}

const HEADER_KEYS = ['title', 'status', 'full-width', 'hide-title', 'template'] as const

function parseBoolean(key: string, value: string | undefined): boolean {
  if (value === undefined) return false
  if (value !== 'true' && value !== 'false') throw new Error(`"${key}" must be "true" or "false", got "${value}"`)
  return value === 'true'
}

// `content`: the page's post_content, which Loopress always leaves blank. `revision`: sent back with a
// write, refused when the page changed since. Both unset on an older plugin.
export type RemotePage = Page & {content?: string; link: string; revision?: string}

// Only on a push of pages/home.html that changed Settings > Reading (see PagesController).
export type PushedPage = RemotePage & {frontPage?: 'set' | 'unset'}

const FRONT_PAGE_NOTES = {
  set: 'now the site front page',
  unset: 'no longer the front page, the site shows its latest posts',
} as const

// A page file is plain HTML, optionally opened by an HTML comment of `key: value` lines:
//
//   <!--
//   title: Legal notice
//   status: publish
//   template: page-no-title
//   -->
//
// A comment rather than YAML front matter so the file stays valid HTML, previewable as is in a
// browser. The header is stripped from what gets pushed. Throws on an unknown key or status so a
// typo never silently falls back to a default. `template` is a template slug the active theme
// offers for pages (one it ships, or a custom one from templates/); it isn't validated here,
// the plugin refuses an unknown one before writing the page, and fails that page's push.
export function parsePageFile(slug: string, raw: string): Page {
  const {body, meta} = parseHtmlHeader(raw, HEADER_KEYS)

  const status = meta.status ?? 'draft'
  if (!isOneOf(PAGE_STATUSES, status)) {
    throw new Error(`status "${status}" is not one of ${PAGE_STATUSES.join(', ')}`)
  }

  return {
    fullWidth: parseBoolean('full-width', meta['full-width']),
    hideTitle: parseBoolean('hide-title', meta['hide-title']),
    html: body,
    slug,
    status,
    template: meta.template ?? '',
    title: (meta.title ?? '') || titleFromSlug(slug),
  }
}

// Dotfiles (.DS_Store, editor droppings) are ignored. A missing directory is "no pages".
export async function readLocalPages(dir: string): Promise<{pages: Page[]; problems: PageProblem[]}> {
  const {files, problems} = await readLocalHtmlFiles(dir, parsePageFile, PAGE_SLUG_RULE)
  return {pages: files, problems}
}

export function frontPageNote(page: PushedPage): string {
  return page.frontPage === undefined ? '' : ` (${FRONT_PAGE_NOTES[page.frontPage]})`
}
