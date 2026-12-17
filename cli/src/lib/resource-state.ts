import {readFile} from 'node:fs/promises'
import {basename, join, relative, sep} from 'node:path'
import pMap from 'p-map'

import {ACF_OBJECT_TYPES, acfEndpoint, acfNormalizeEndpoint, type AcfObjectType, getAcfKey, withDefaultBindings} from '../utils/acf-format.js'
import {blockFilesToPush, BLOCKS_ENDPOINT, excludedBlockFiles, formatBlockProblems, readLocalBlocks, type RemoteBlock} from '../utils/block-format.js'
import {isWpackagist} from '../utils/composer.js'
import {
  CPT_SPEC,
  type DeclaredTypeSpec,
  fileExtension,
  META_SPEC,
  parseDeclaredFile,
  PATTERN_SPEC,
  type RemoteDeclaredType,
  ROLE_SPEC,
  TAXONOMY_SPEC,
} from '../utils/declared-type-format.js'
import {FORM_ENDPOINT, formatStrippedStrings, getFormId, getFormTitle, sanitizeForm, strippedStrings} from '../utils/form-format.js'
import {getMenuSlug, MENU_ENDPOINT, MENU_LOCATIONS_ENDPOINT} from '../utils/menu-format.js'
import {type LocalOption, optionEndpoint, parseLocalOption, type RemoteOption} from '../utils/option-format.js'
import {formatPageProblems, type Page, PAGES_ENDPOINT, readLocalHtmlFiles, readLocalPages} from '../utils/page-format.js'
import {type ResourceDirKind} from '../utils/resource-dirs.js'
import {normalizeSnippet, SNIPPETS_ENDPOINT, stripPhpOpeningTag, unsupportedLocation} from '../utils/snippet-format.js'
import {CHILD_THEME_ENDPOINT, type ChildTheme, parsePartFile, parseTemplateFile, type Part, type Template, TEMPLATE_SLUG_RULE} from '../utils/template-format.js'
import {
  canonicalGlobalStyles,
  getActiveThemeGlobalStyles,
  globalStylesEndpoint,
  type GlobalStylesRecord,
  THEME_STYLES_FILE_SUFFIX,
} from '../utils/theme-styles-format.js'
import {type ResourceState} from './diff-state.js'
import {loadFiles} from './load-files.js'
import {loadSnippets} from './load-snippets.js'
import {causeOf, errorCode, isRecord} from './narrow.js'
import {isApplicative404, isNotFoundError, SITE_REQUEST_CONCURRENCY, type WpClient} from './wp-client.js'

// A resource `lps diff` knows how to compare. `remote` reads and normalizes the live state
// from WordPress; `local` reads and normalizes the same shape from the tracked files. Both
// project to the exact same "canonical" value per item so a deep-equal check reflects real
// drift, not serialization quirks (key order, a re-added `<?php` tag, a rendered-HTML field
// that changes on every read). `dirKind` is how the local base directory is resolved. `dir` is
// passed to every `remote` call (not just `local`'s) so a provider whose remote endpoint has no
// notion of "everything" (options: no bulk value listing, by design) can read the locally
// tracked id set to know what to compare; every other provider's remote endpoint already
// returns its full inventory and ignores this argument.
//
// `local` takes the site it is compared against when the files alone don't say what the site
// would store (ACF fills in its defaults on save): that provider asks the site to normalize them.
export type ResourceStateProvider = {
  dirKind: ResourceDirKind
  // The extension of one item's file (`.php` for api/foo.php), when the resource has one: tells
  // which exclude globs name a site-only item. Unset, every resource file extension is tried.
  fileExtension?: string
  // The file one item's id is read from, relative to the resource directory, when the id is not
  // that path without its extension (a menu's `menu/<slug>`). Undefined: no file can be told.
  fileName?(id: string): string | undefined
  local(dir: string, onWarn: (message: string) => void, wp?: WpClient): Promise<ResourceState>
  // Rewrites the local state so it reads like the site's where the files leave a decision to the
  // site (options: an "auto" autoload). Only for a comparison of the local files against the site
  // (diff, push preview, outside-edit check), never for snapshots or two-site comparisons, which
  // must keep what each site reports.
  matchSite?(local: ResourceState, remote: ResourceState): ResourceState
  remote(wp: WpClient, onWarn: (message: string) => void, dir: string): Promise<ResourceState>
  resource: string
  title: string
}

function readJson(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed) || Array.isArray(parsed)) {
    throw new Error('not a JSON object')
  }

  return parsed
}

// Removes top-level keys that the server rewrites without the tracked configuration itself
// changing (save timestamps, hit counters), so a `diff` between two independently-configured
// environments reports real differences only. Top-level only: a nested user field that happens
// to share a name is never touched.
export function omit(object: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)))
}

// ACF's export JSON carries `modified` (a unix timestamp bumped on every save in wp-admin).
export const ACF_VOLATILE_KEYS = ['modified'] as const
// A WPForms form is a WP post; `modified`/`modified_gmt` move on every edit.
const FORM_VOLATILE_KEYS = ['modified', 'modified_gmt'] as const

// ---- snippets -------------------------------------------------------------------------------

// `id` becomes the map key; a missing `description` reads as ''. A PHP
// snippet's `code` has its leading `<?php` stripped on both sides: `snippet pull` re-adds it
// for editor friendliness, WordPress stores only the body. Other types keep it, it's content.
function canonicalSnippet(snippet: {
  active: boolean
  code: string
  description?: string | undefined
  insertMethod: string
  location: string
  name: string
  priority: number
  shortcodeAttributes: string[]
  tags: string[]
  type: string
}): Record<string, unknown> {
  return {
    active: snippet.active,
    code: snippet.type === 'php' ? stripPhpOpeningTag(snippet.code) : snippet.code,
    description: snippet.description ?? '',
    insertMethod: snippet.insertMethod,
    location: snippet.location,
    name: snippet.name,
    priority: snippet.priority,
    shortcodeAttributes: [...snippet.shortcodeAttributes],
    tags: [...snippet.tags],
    type: snippet.type,
  }
}

const snippetProvider: ResourceStateProvider = {
  dirKind: 'snippets',
  async local(dir, onWarn) {
    const state: ResourceState = new Map()

    let snippets
    try {
      snippets = await loadSnippets(dir, onWarn)
    } catch (error) {
      // A directory that was never created is "nothing tracked locally", the same tolerance
      // loadFiles/readdirTolerant already have; loadSnippets wraps the ENOENT in its own Error.
      if (errorCode(causeOf(error)) === 'ENOENT') return state
      throw error
    }

    for (const snippet of snippets) {
      const id = snippet.id === undefined ? `local:${basename(snippet.path)}` : String(snippet.id)
      state.set(id, canonicalSnippet(snippet))
    }

    return state
  },
  async remote(wp) {
    const raw = await wp.get<Array<Record<string, unknown>>>(SNIPPETS_ENDPOINT)
    const state: ResourceState = new Map()
    for (const item of raw) {
      // Never pulled (see unsupportedLocation()), so not reported as missing from the repo.
      if (unsupportedLocation(item) !== null) continue
      const snippet = normalizeSnippet(item)
      state.set(String(snippet.id), canonicalSnippet(snippet))
    }

    return state
  },
  resource: 'snippet',
  title: 'Snippets',
}

// ---- forms -------------------------------------------------------------------------------

// The form plugin's own JSON (WPForms today) round-trips untouched through pull/push, so
// (minus save timestamps) the whole object is the compared value, same "deliberately loose"
// stance as form-format.ts.
const formProvider: ResourceStateProvider = {
  dirKind: 'form',
  fileExtension: '.json',
  async local(dir, onWarn) {
    const entries = await loadFiles<{file: string; value: Record<string, unknown>}>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse: (raw, filePath) => ({file: basename(filePath, '.json'), value: readJson(raw)}),
    })
    const state: ResourceState = new Map()
    for (const {file, value} of entries) {
      const formId = getFormId(value)
      state.set(formId === null ? `local:${file}` : String(formId), omit(value, FORM_VOLATILE_KEYS))
      // Said even when the site already holds the stripped copy (no drift): `form push` refuses
      // this file without --overwrite.
      const stripped = strippedStrings(value)
      if (stripped.length > 0) onWarn(`A push would strip active content: ${formatStrippedStrings(getFormTitle(value), stripped)}`)
    }

    return state
  },
  // The site strips active content (`<script>`, `<style>`, `on*=`) from every pushed string, so a
  // file holding some is compared as what the site would store: `form diff` and the push preview
  // show what a push would remove from the site. `local` warns about the file either way.
  matchSite(local) {
    return new Map([...local].map(([id, value]) => [id, isRecord(value) ? sanitizeForm(value) : value]))
  },
  async remote(wp) {
    const raw = await wp.get<Array<Record<string, unknown>>>(FORM_ENDPOINT)
    const state: ResourceState = new Map()
    for (const form of raw) {
      const formId = getFormId(form)
      if (formId !== null) state.set(String(formId), omit(form, FORM_VOLATILE_KEYS))
    }

    return state
  },
  resource: 'form',
  title: 'Forms',
}

// ---- ACF --------------------------------------------------------------------------------

// ACF's export JSON is large, deeply nested, and versioned by ACF itself; `key` is the stable
// identity and the whole object (minus the `modified` timestamp) is compared. Ids are
// namespaced by object type (`field-groups/group_x`) since keys are only unique within a type.
// The site stores every setting, defaults included, while a hand- or agent-written file holds
// only what its author wrote: given the site, the local side is what the site would store
// (ACF's own normalization, nothing saved), or every such file would read as drift forever.
export async function normalizeAcf(wp: WpClient, type: AcfObjectType, objects: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
  try {
    return await wp.post<Array<Record<string, unknown>>>(acfNormalizeEndpoint(type), {objects})
  } catch (error) {
    // A plugin older than the route: compared as written, as before it existed.
    if (isNotFoundError(error)) return objects
    throw error
  }
}

const acfProvider: ResourceStateProvider = {
  dirKind: 'acf',
  fileExtension: '.json',
  async local(dir, onWarn, wp) {
    const state: ResourceState = new Map()
    // One type after another: the warnings come out grouped by type.
    await pMap(ACF_OBJECT_TYPES, async (type) => {
      const files = await loadFiles<Record<string, unknown>>(join(dir, type), {
        extension: '.json',
        onSkip: onWarn,
        parse: readJson,
      })
      const objects = wp && files.length > 0 ? await normalizeAcf(wp, type, files) : files
      for (const object of objects) {
        const key = getAcfKey(object)
        if (key !== null) state.set(`${type}/${key}`, withDefaultBindings(omit(object, ACF_VOLATILE_KEYS)))
      }
    }, {concurrency: 1})

    return state
  },
  async remote(wp) {
    const state: ResourceState = new Map()
    const lists = await pMap(ACF_OBJECT_TYPES, async (type) => ({objects: await wp.get<Array<Record<string, unknown>>>(acfEndpoint(type)), type}), {concurrency: SITE_REQUEST_CONCURRENCY})
    for (const {objects, type} of lists) {
      for (const object of objects) {
        const key = getAcfKey(object)
        if (key !== null) state.set(`${type}/${key}`, withDefaultBindings(omit(object, ACF_VOLATILE_KEYS)))
      }
    }

    return state
  },
  resource: 'acf',
  title: 'ACF',
}

// ---- PHP file directories (REST routes, hooks) -----------------------------------------

function filesToState(files: Array<{content: string; filename: string}>): ResourceState {
  const state: ResourceState = new Map()
  for (const file of files) state.set(file.filename, file.content)
  return state
}

// api/ and hooks/ are both just a recursive directory of PHP files whose text is compared
// verbatim (line diff on change), no server-side normalization to undo. Only the directory
// kind, the endpoint and the labels differ.
function phpFilesProvider(spec: {
  dirKind: ResourceDirKind
  endpoint: string
  resource: string
  title: string
}): ResourceStateProvider {
  return {
    dirKind: spec.dirKind,
    fileExtension: '.php',
    async local(dir, onWarn) {
      return filesToState(
        await loadFiles<{content: string; filename: string}>(dir, {
          extension: '.php',
          onSkip: onWarn,
          parse: (raw, filePath) => ({
            content: raw,
            filename: relative(dir, filePath).slice(0, -'.php'.length).split(sep).join('/'),
          }),
          recursive: true,
        }),
      )
    },
    async remote(wp) {
      return filesToState(await wp.get<Array<{content: string; filename: string}>>(spec.endpoint))
    },
    resource: spec.resource,
    title: spec.title,
  }
}

const routeProvider = phpFilesProvider({
  dirKind: 'route',
  endpoint: 'loopress/v1/api-files',
  resource: 'route',
  title: 'REST routes',
})

const hookProvider = phpFilesProvider({
  dirKind: 'hooks',
  endpoint: 'loopress/v1/hook-files',
  resource: 'hook',
  title: 'Hooks',
})

// ---- Dynamic blocks -------------------------------------------------------------------

// Keyed by slug, compared on the whole folder (file name => text). A local problem fails the
// resource, the same stance as pages: pushing would stop on it anyway.
const blockProvider: ResourceStateProvider = {
  dirKind: 'block',
  // A block is a folder: only the bare `blocks/<slug>` path names a site-only block.
  fileExtension: '',
  // A file the environment excludes inside a block folder keeps the site's copy, as the push
  // sends it back: without `wp`, that file is just left out.
  async local(dir, _onWarn, wp) {
    const {blocks, problems} = await readLocalBlocks(dir)
    if (problems.length > 0) throw new Error(formatBlockProblems(problems))
    const withExcluded = wp !== undefined && blocks.some((block) => excludedBlockFiles(dir, block.slug).length > 0)
    const site = withExcluded ? new Map((await wp.get<RemoteBlock[]>(BLOCKS_ENDPOINT)).map((block) => [block.slug, block.files])) : undefined
    return new Map(blocks.map((block) => [block.slug, site ? blockFilesToPush(dir, block, site.get(block.slug)) : block.files]))
  },
  async remote(wp) {
    const blocks = await wp.get<RemoteBlock[]>(BLOCKS_ENDPOINT)
    return new Map(blocks.map((block) => [block.slug, block.files]))
  },
  resource: 'block',
  title: 'Dynamic blocks',
}

// ---- Pages ------------------------------------------------------------------------------

// Keyed by slug (the page's identity on both sides). `link` is server-derived and never
// compared. A local problem (a `.php` in pages/, a bad header) fails the whole resource rather
// than hiding that page, the same stop-everything stance as `page push`.
// The header fields are compared too, so a rollback puts them back, but only when they differ
// from the header's defaults: a page with the default header reads the same as in a snapshot
// written before they were compared.
function canonicalPage(page: Page): Record<string, unknown> {
  return {
    ...(page.fullWidth && {fullWidth: true}),
    ...(page.hideTitle && {hideTitle: true}),
    html: page.html,
    status: page.status,
    ...(page.template && {template: page.template}),
    title: page.title,
  }
}

const pageProvider: ResourceStateProvider = {
  dirKind: 'page',
  async local(dir) {
    const {pages, problems} = await readLocalPages(dir)
    if (problems.length > 0) throw new Error(formatPageProblems(problems))
    return new Map(pages.map((page) => [page.slug, canonicalPage(page)]))
  },
  async remote(wp) {
    const pages = await wp.get<Page[]>(PAGES_ENDPOINT)
    return new Map(pages.map((page) => [page.slug, canonicalPage(page)]))
  },
  resource: 'page',
  title: 'Pages',
}

// ---- Templates and parts ---------------------------------------------------------------

// Both live in the Loopress child theme (ChildThemeController), one GET answers for both. A
// template or part edited in the Site Editor gets `siteEditor: 'customized'` on the remote side
// only, so it always shows as drift: its database copy is what the site renders, not the file.
function childThemeFiles(child: ChildTheme, kind: 'parts' | 'templates'): ResourceState {
  const files: Array<Part | Template> = child[kind]
  const state: ResourceState = new Map(files.map(({slug, ...rest}) => [slug, rest]))
  for (const entry of child.customized) {
    const [dir, slug] = entry.split('/', 2)
    if (dir === kind && slug !== undefined) {
      const existing = state.get(slug)
      state.set(slug, {...(isRecord(existing) && existing), siteEditor: 'customized'})
    }
  }

  return state
}

async function childThemeState(wp: WpClient, kind: 'parts' | 'templates'): Promise<ResourceState> {
  return childThemeFiles(await wp.get<ChildTheme>(CHILD_THEME_ENDPOINT), kind)
}

// The whole child theme, as `lps theme child push` writes it in one mirroring PUT: ids are
// `templates/<slug>`, `parts/<slug>` and `css/<file>` (`css/style.css`, `css/blocks/core/button.css`).
// The site only reports each CSS file's sha256, so that is the compared value: the CSS itself is
// kept in the push's snapshot payload (commands/theme/child/push.ts). Not in
// RESOURCE_STATE_PROVIDERS: `lps diff` already compares templates and parts on their own, and
// nothing reads the CSS back from the local files to compare with.
export function childThemeSnapshotState(child: ChildTheme): ResourceState {
  const state: ResourceState = new Map()
  for (const kind of ['templates', 'parts'] as const) {
    for (const [slug, value] of childThemeFiles(child, kind)) state.set(`${kind}/${slug}`, value)
  }

  for (const [file, hash] of Object.entries(child.css ?? {})) state.set(`css/${file}`, hash)
  // The child of the active theme: another parent activated since the push shows as drift, and
  // the rollback refuses to write one theme's snapshot into another's child.
  state.set('stylesheet', child.stylesheet)
  return state
}

export const childThemeProvider: ResourceStateProvider = {
  dirKind: 'template',
  local: () => Promise.reject(new Error('The child theme is only compared on the site, see `lps diff --only template --only part`.')),
  remote: async (wp) => childThemeSnapshotState(await wp.get<ChildTheme>(CHILD_THEME_ENDPOINT)),
  resource: 'theme-template',
  title: 'Child theme (templates, parts and CSS)',
}

const templateProvider: ResourceStateProvider = {
  dirKind: 'template',
  fileExtension: '.html',
  async local(dir) {
    const {files, problems} = await readLocalHtmlFiles(dir, parseTemplateFile, TEMPLATE_SLUG_RULE)
    if (problems.length > 0) throw new Error(formatPageProblems(problems))
    return new Map(files.map(({slug, ...rest}) => [slug, rest]))
  },
  remote: async (wp) => childThemeState(wp, 'templates'),
  resource: 'template',
  title: 'Templates',
}

const partProvider: ResourceStateProvider = {
  dirKind: 'part',
  fileExtension: '.html',
  async local(dir) {
    const {files, problems} = await readLocalHtmlFiles(dir, parsePartFile, TEMPLATE_SLUG_RULE)
    if (problems.length > 0) throw new Error(formatPageProblems(problems))
    return new Map(files.map(({slug, ...rest}) => [slug, rest]))
  },
  remote: async (wp) => childThemeState(wp, 'parts'),
  resource: 'part',
  title: 'Template parts',
}

// ---- Menus --------------------------------------------------------------------------------

// Every item's post_type/taxonomy target is already resolved to `object`/`objectSlug` by the
// REST layer (MenuService), never a raw `_menu_item_object_id`, so the exported tree is already
// portable and compared as-is. `warnings` is diagnostic (a dangling item, an off-environment
// custom URL, ...), not tracked configuration, so it's dropped before comparing, the same
// "volatile key" treatment ACF/forms/redirects give their own server-computed fields. `revision`
// (#234) is bookkeeping for menu push's conditional-write precondition, not tracked configuration
// either: it's a pure hash of name + items, so it never disagrees when they don't, but a local
// file pulled before this field existed simply wouldn't have it, which must never show up as
// drift on its own.
const MENU_VOLATILE_KEYS = ['revision', 'warnings'] as const
// The reserved local filename for menu locations, see commands/menu/pull.ts.
const MENU_LOCATIONS_FILE = 'menu-locations'

function canonicalMenu(menu: Record<string, unknown>): Record<string, unknown> {
  return omit(menu, MENU_VOLATILE_KEYS)
}

const menuProvider: ResourceStateProvider = {
  dirKind: 'menu',
  fileExtension: '.json',
  fileName(id) {
    if (id === MENU_LOCATIONS_FILE) return `${id}.json`
    return id.startsWith('menu/') ? `${id.slice('menu/'.length)}.json` : undefined
  },
  async local(dir, onWarn) {
    const state: ResourceState = new Map()

    const entries = await loadFiles<{file: string; value: Record<string, unknown>}>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse: (raw, filePath) => ({file: basename(filePath, '.json'), value: readJson(raw)}),
    })
    for (const {file, value} of entries) {
      if (file === MENU_LOCATIONS_FILE) {
        // An absent file reads like `{}`: locations are additive, and a pull writes none for a theme without any.
        if (Object.keys(value).length > 0) state.set(MENU_LOCATIONS_FILE, value)
        continue
      }

      const slug = getMenuSlug(value) ?? `local:${file}`
      state.set(`menu/${slug}`, canonicalMenu(value))
    }

    return state
  },
  async remote(wp) {
    const state: ResourceState = new Map()

    const menus = await wp.get<Array<Record<string, unknown>>>(MENU_ENDPOINT)
    for (const menu of menus) {
      const slug = getMenuSlug(menu)
      if (slug !== null) state.set(`menu/${slug}`, canonicalMenu(menu))
    }

    const locations = await wp.get<Record<string, unknown>>(MENU_LOCATIONS_ENDPOINT)
    if (Object.keys(locations).length > 0) state.set(MENU_LOCATIONS_FILE, locations)

    return state
  },
  // A kept file may name locations the active theme does not register (a theme switch): `menu
  // push` leaves them out, so they are no difference either.
  matchSite(local, remote) {
    const file = local.get(MENU_LOCATIONS_FILE)
    if (!isRecord(file)) return local
    const registered = remote.get(MENU_LOCATIONS_FILE)
    const known = Object.fromEntries(Object.entries(file).filter(([location]) => isRecord(registered) && Object.hasOwn(registered, location)))
    const next = new Map(local)
    if (Object.keys(known).length > 0) next.set(MENU_LOCATIONS_FILE, known)
    else next.delete(MENU_LOCATIONS_FILE)
    return next
  },
  resource: 'menu',
  title: 'Menus',
}

// ---- Custom post types, taxonomies, post meta, roles and patterns ---------------------------------------

// Keyed by slug (the local file name), compared on the bare arguments: `revision` is push
// bookkeeping, never part of the file.
function declaredTypeProvider(spec: DeclaredTypeSpec, title: string): ResourceStateProvider {
  return {
    dirKind: spec.dirKind,
    fileExtension: fileExtension(spec),
    async local(dir, onWarn) {
      const entries = await loadFiles<{args: Record<string, unknown>; slug: string}>(dir, {
        extension: fileExtension(spec),
        onSkip: onWarn,
        parse: (raw, filePath) => parseDeclaredFile(spec, filePath, raw),
      })

      return new Map(entries.map(({args, slug}) => [slug, args]))
    },
    async remote(wp) {
      const items = await wp.get<RemoteDeclaredType[]>(spec.endpoint)
      return new Map(items.map(({args, slug}) => [slug, args]))
    },
    resource: spec.cliName,
    title,
  }
}

const cptProvider = declaredTypeProvider(CPT_SPEC, 'Post types')
const taxonomyProvider = declaredTypeProvider(TAXONOMY_SPEC, 'Taxonomies')
const metaProvider = declaredTypeProvider(META_SPEC, 'Post meta')
const roleProvider = declaredTypeProvider(ROLE_SPEC, 'Roles')
const patternProvider = declaredTypeProvider(PATTERN_SPEC, 'Patterns')

// ---- Options ------------------------------------------------------------------------------

// Unlike every provider above, remote() has no "everything" endpoint to read: GET /options only
// lists names, never values (by design, see OptionsController), so both sides compare exactly
// the locally tracked set, read from `dir` on the remote side too (see ResourceStateProvider's
// docstring). `readonly` is a local policy flag with no WordPress counterpart, left out of both
// sides so it can never itself show up as drift.
const WORDPRESS_DECIDED_AUTOLOAD = new Set(['auto', 'auto-off', 'auto-on'])

const optionsProvider: ResourceStateProvider = {
  dirKind: 'options',
  fileExtension: '.json',
  async local(dir, onWarn) {
    const entries = await loadFiles<{autoload: string; name: string; value: unknown}>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse(raw) {
        const option = parseLocalOption(raw)
        return {autoload: option.autoload, name: option.name, value: option.value}
      },
    })

    const state: ResourceState = new Map()
    for (const {autoload, name, value} of entries) state.set(name, {autoload, value})
    return state
  },
  // "auto" spellings mean WordPress decides, and reports what it decided: equal to the site's value
  // by design, but only against the site (remote() keeps the raw value for snapshots and diffs
  // between two sites).
  matchSite(local, remote) {
    return new Map(
      [...local].map(([name, entry]) => {
        const siteEntry = remote.get(name)
        if (!isRecord(entry) || !isRecord(siteEntry) || typeof entry.autoload !== 'string' || !WORDPRESS_DECIDED_AUTOLOAD.has(entry.autoload)) return [name, entry]
        return [name, {...entry, autoload: siteEntry.autoload}]
      }),
    )
  },
  async remote(wp, onWarn, dir) {
    const tracked = await loadFiles<LocalOption>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse: parseLocalOption,
    })

    const options = await pMap(
      tracked,
      async ({name, refs}) => {
        try {
          // With the file's refs, so post references compare as paths on both sides.
          const option = await wp.get<RemoteOption>(optionEndpoint(name, refs))
          return [name, {autoload: option.autoload, value: option.value}] as const
        } catch (error) {
          if (!isNotFoundError(error)) throw error
          // Absent on this environment (never pushed here, or deleted there): left out of the
          // map, which reads as "removed" on this side, exactly the right signal.
          return null
        }
      },
      {concurrency: SITE_REQUEST_CONCURRENCY},
    )

    return new Map(options.filter((option) => option !== null))
  },
  resource: 'option',
  title: 'Options',
}

// ---- Theme styles (Global Styles) ----------------------------------------------------------

function isEmptyCustomization(canonical: Record<string, unknown>): boolean {
  return Object.values(canonical).every((part) => typeof part === 'object' && part !== null && Object.keys(part).length === 0)
}

// Local files are named `<stylesheet>-global-styles.json`, keyed by stylesheet so a directory
// that has accumulated files from more than one previously-active theme still compares each one
// individually rather than colliding on a single key.
const themeStylesProvider: ResourceStateProvider = {
  dirKind: 'themeStyles',
  fileExtension: '.json',
  fileName: (stylesheet) => `${stylesheet}${THEME_STYLES_FILE_SUFFIX}`,
  async local(dir, onWarn) {
    const entries = await loadFiles<{stylesheet: string; value: Record<string, unknown>}>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse(raw, filePath) {
        const name = basename(filePath)
        const stylesheet = name.endsWith(THEME_STYLES_FILE_SUFFIX) ? name.slice(0, -THEME_STYLES_FILE_SUFFIX.length) : basename(filePath, '.json')
        return {stylesheet, value: readJson(raw)}
      },
    })

    const state: ResourceState = new Map()
    for (const {stylesheet, value} of entries) {
      const canonical = canonicalGlobalStyles(value)
      if (!isEmptyCustomization(canonical)) state.set(stylesheet, canonical)
    }

    return state
  },
  // Only the active theme's Global Styles are compared (see theme-styles-format.ts): a classic
  // active theme has no Styles screen at all, surfaced here as a normal provider error, the same
  // "inconclusive for this resource" treatment DiffCommand gives any other fetch failure.
  async remote(wp) {
    const {id, stylesheet} = await getActiveThemeGlobalStyles(wp)
    const item = await wp.get<GlobalStylesRecord>(globalStylesEndpoint(id))

    // A theme never customized in the Site Editor has no Global Styles to track: no entry, so the
    // diff of a project that tracks none is not "removed".
    const canonical = canonicalGlobalStyles(item)
    return isEmptyCustomization(canonical) ? new Map() : new Map([[stylesheet, canonical]])
  },
  resource: 'theme-style',
  title: 'Theme styles',
}

export const RESOURCE_STATE_PROVIDERS: ResourceStateProvider[] = [
  snippetProvider,
  formProvider,
  acfProvider,
  routeProvider,
  hookProvider,
  blockProvider,
  templateProvider,
  partProvider,
  pageProvider,
  menuProvider,
  cptProvider,
  taxonomyProvider,
  metaProvider,
  roleProvider,
  patternProvider,
  optionsProvider,
  themeStylesProvider,
]

export function getResourceStateProvider(resource: string): ResourceStateProvider {
  const provider = RESOURCE_STATE_PROVIDERS.find((candidate) => candidate.resource === resource)
  if (!provider) throw new Error(`No resource-state provider for "${resource}"`)
  return provider
}

// ---- Composer ---------------------------------------------------------------------------

// Composer isn't a directory of items but two files at the project root, so it sits outside
// RESOURCE_STATE_PROVIDERS. The compared value is each file's text.
const COMPOSER_JSON_ENDPOINT = 'loopress/v1/composer/json'
const COMPOSER_LOCK_ENDPOINT = 'loopress/v1/composer/lock'

// Environment metadata, not packages: each server realigns `config.platform.php` on its own
// PHP_VERSION and writes its Composer version and the resolution time into the lock. They
// differ between two sites with the same packages, so they never count as drift.
type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function without(object: JsonObject, ...keys: string[]): JsonObject {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)))
}

function normalizeJson(text: string, strip: (data: JsonObject) => JsonObject): string {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return text
  }

  return isObject(data) ? `${JSON.stringify(strip(data), null, 4)}\n` : text
}

// The WordPress.org plugins and themes a plugin push writes into the site's composer.json, which
// `lps composer pull` leaves out of the local file (loopress.json owns them, see withoutWpackagist).
function stripWpackagist(section: unknown): unknown {
  return isObject(section) ? Object.fromEntries(Object.entries(section).filter(([name]) => !isWpackagist(name))) : section
}

function withoutWpackagistEntries(data: JsonObject): JsonObject {
  return {
    ...data,
    ...(data.require !== undefined && {require: stripWpackagist(data.require)}),
    ...(data['require-dev'] !== undefined && {'require-dev': stripWpackagist(data['require-dev'])}),
  }
}

// The site adds an empty `"require-dev": {}` to a composer.json that had none: absent and empty are the same.
function withoutEmptyRequireDev(data: JsonObject): JsonObject {
  const dev = data['require-dev']
  const empty = Array.isArray(dev) ? dev.length === 0 : isObject(dev) && Object.keys(dev).length === 0
  return empty ? without(data, 'require-dev') : data
}

export function normalizeComposerJson(text: string): string {
  return normalizeJson(text, (raw) => {
    const data = withoutEmptyRequireDev(withoutWpackagistEntries(raw))
    const {config} = data
    if (!isObject(config)) return data
    const {platform} = config
    const platformRest = isObject(platform) ? without(platform, 'php') : platform
    const nextConfig =
      isObject(platformRest) && Object.keys(platformRest).length === 0
        ? without(config, 'platform')
        : {...config, ...(platform !== undefined && {platform: platformRest})}
    return Object.keys(nextConfig).length === 0 ? without(data, 'config') : {...data, config: nextConfig}
  })
}

function stripPublishedTime(list: unknown): unknown {
  return Array.isArray(list) ? list.map((pkg: unknown) => (isObject(pkg) ? without(pkg, 'published-time', 'time') : pkg)) : list
}

export function normalizeComposerLock(text: string): string {
  return normalizeJson(text, (data) => ({
    ...without(data, 'platform-overrides', 'plugin-api-version', 'content-hash'),
    ...(data.packages !== undefined && {packages: stripPublishedTime(data.packages)}),
    ...(data['packages-dev'] !== undefined && {'packages-dev': stripPublishedTime(data['packages-dev'])}),
  }))
}

// The state to compare: the raw one (kept as is for rollback snapshots) minus that metadata.
export function normalizeComposerState(state: ResourceState): ResourceState {
  const normalized: ResourceState = new Map()
  for (const [file, text] of state) {
    if (typeof text === 'string') {normalized.set(file, file === 'composer.json' ? normalizeComposerJson(text) : normalizeComposerLock(text))}
    else {normalized.set(file, text)}
  }

  return normalized
}

export async function composerRemoteState(wp: WpClient): Promise<ResourceState> {
  const state: ResourceState = new Map()

  const {composerJson} = await wp.get<{composerJson: string}>(COMPOSER_JSON_ENDPOINT)
  state.set('composer.json', composerJson)

  try {
    const {composerLock} = await wp.get<{composerLock: string}>(COMPOSER_LOCK_ENDPOINT)
    state.set('composer.lock', composerLock)
  } catch (error) {
    // A site that never pushed Composer dependencies has no lock yet, the same tolerated 404
    // as `composer pull`.
    if (!isApplicative404(error, 'composer.lock not found')) throw error
  }

  return state
}

export async function composerLocalState(rootDir: string): Promise<ResourceState> {
  const files = await Promise.all(
    ['composer.json', 'composer.lock'].map(async (file) => {
      try {
        return [file, await readFile(join(rootDir, file), 'utf8')] as const
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error
        return null
      }
    }),
  )

  return new Map(files.filter((file) => file !== null))
}
