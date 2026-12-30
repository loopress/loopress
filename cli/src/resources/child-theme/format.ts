import {type PageProblem, parseHtmlHeader, readLocalHtmlFiles, type SlugRule, titleFromSlug} from '../../adapters/files/html-files.js'

export const CHILD_THEME_ENDPOINT = 'loopress/v1/child-theme'

// Mirrored server-side in ChildThemeController. Looser than a page slug: the template hierarchy
// embeds post type and taxonomy slugs as is (`taxonomy-download_tag`, `single-my_type`), and those
// follow sanitize_key(), so lowercase letters, digits, `_` and `-`.
export const TEMPLATE_SLUG_RULE: SlugRule = {
  message: 'the file name must be lowercase letters, digits, "_" and "-" (e.g. "taxonomy-download_tag.html")',
  pattern: /^[a-z0-9_-]+$/u,
}

// theme/templates/<slug>.html. `title`/`postTypes` only when the header declares them: they become the
// template's `customTemplates` entry in the child theme's theme.json (ChildThemeController).
export type Template = {
  html: string
  postTypes?: string[]
  slug: string
  title?: string
}

// theme/parts/<slug>.html, always registered in the child's `templateParts`.
export type Part = {
  area: string
  html: string
  slug: string
  title: string
}

// A file added, edited or deleted on the server by hand (FTP, an editor, another plugin). `pushed`:
// the sha256 Loopress wrote, for the last two.
export type OutsideChange = {path: string; pushed?: string; status: 'added' | 'deleted' | 'edited'}

// What ChildThemeController answers on GET and PUT.
export type ChildTheme = {
  active: boolean
  // sha256 of each font or image (`assets/logo.svg`). Absent from an older plugin.
  assets?: Record<string, string>
  // sha256 of each CSS file as pushed (`style.css`, `blocks/core/button.css`). Absent from a
  // plugin older than the dry run's CSS statuses.
  css?: Record<string, string>
  // Templates/parts edited in the Site Editor: their database copy wins over the child's file.
  customized: string[]
  exists: boolean
  // sha256 of every file in the child's folder, the ones Loopress did not write included, sent back
  // by a push for the site to check nothing moved. Absent from an older plugin, like the two below.
  files?: Record<string, string>
  // The files generated from the parent (theme.json, style.css header) are what a push writes
  // today. Absent from an older plugin.
  generatedCurrent?: boolean
  // The bytes one PUT takes, for one file and in total. Absent from an older plugin.
  maxFileBytes?: number
  maxTotalBytes?: number
  // What differs in that folder from the last push, from any machine: the plugin records what it writes.
  outsideChanges?: OutsideChange[]
  parent: string
  parts: Part[]
  // False: the last push came from a plugin that recorded no hashes, so `outsideChanges` only names
  // the files Loopress cannot have written.
  recorded?: boolean
  stylesheet: string
  templates: Template[]
  // Names of the pushed theme/blocks/ files that no block is registered under on the site.
  // Absent from a plugin older than the theme CSS.
  unknownBlocks?: string[]
  // PUT only: what went wrong once the new child theme was live.
  warnings?: string[]
}

// A block delimiter as the first line (`<!-- wp:template-part ... /-->`, the usual one) is markup,
// not a header.
const BLOCK_START = /^\s*<!--\s*\/?wp:/u

// `{"slug":"header","theme":"twentytwentyfive"}` makes WordPress load the named theme's part, so
// the child's own parts/header.html would be silently ignored.
const THEMED_PART = /<!--\s*wp:template-part\s+\{[^}]*"theme"\s*:/u

function parseFile(raw: string, keys: readonly string[]): {body: string; meta: Record<string, string>} {
  const parsed = BLOCK_START.test(raw) ? {body: raw, meta: {}} : parseHtmlHeader(raw, keys)
  if (THEMED_PART.test(parsed.body)) {
    throw new Error('a template-part block has a "theme" attribute, remove it: WordPress would load that theme\'s part instead of the one in parts/')
  }

  return parsed
}

export function parseTemplateFile(slug: string, raw: string): Template {
  const {body, meta} = parseFile(raw, ['title', 'postTypes'])
  const template: Template = {html: body, slug}
  if (meta.title) template.title = meta.title
  if (meta.postTypes) template.postTypes = meta.postTypes.split(',').map((type) => type.trim()).filter(Boolean)
  return template
}

// `area` defaults from the name, the way themes name their parts: header, header-large-title...
export function parsePartFile(slug: string, raw: string): Part {
  const {body, meta} = parseFile(raw, ['title', 'area'])
  const nameArea = /^(header|footer)(?:-|$)/u.exec(slug)?.[1] ?? 'uncategorized'
  return {area: (meta.area ?? '') || nameArea, html: body, slug, title: (meta.title ?? '') || titleFromSlug(slug)}
}

// Same directory rules as pages/ (flat, `.html` only), with template slugs, every problem at once.
export async function readLocalTemplates(
  templatesDir: string,
  partsDir: string,
): Promise<{parts: Part[]; problems: PageProblem[]; templates: Template[]}> {
  const templates = await readLocalHtmlFiles(templatesDir, parseTemplateFile, TEMPLATE_SLUG_RULE)
  const parts = await readLocalHtmlFiles(partsDir, parsePartFile, TEMPLATE_SLUG_RULE)
  return {parts: parts.files, problems: [...templates.problems, ...parts.problems], templates: templates.files}
}
