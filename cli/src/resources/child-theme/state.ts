import type {WpClient} from '../../adapters/wordpress/wp-client.js'
import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {formatPageProblems, readLocalHtmlFiles} from '../../adapters/files/html-files.js'
import {isRecord} from '../../utils/narrow.js'
import {CHILD_THEME_ENDPOINT, type ChildTheme, parsePartFile, parseTemplateFile, type Part, type Template, TEMPLATE_SLUG_RULE} from './format.js'
import {isTemplateFile} from './outside-changes.js'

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
// `templates/<slug>`, `parts/<slug>`, `css/<file>` (`css/style.css`, `css/blocks/core/button.css`) and
// `files/<path>` for a file changed by hand on the server.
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
  // What Loopress did not write (`files/functions.php`) or no longer recognizes. Templates, parts and
  // block stylesheets are above. Own keys only: a file can be named `constructor`.
  for (const {path, status} of child.outsideChanges ?? []) {
    if (status !== 'deleted' && !isTemplateFile(path) && (path === 'style.css' || !Object.hasOwn(child.css ?? {}, path))) state.set(`files/${path}`, child.files?.[path])
  }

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

export const templateProvider: ResourceStateProvider = {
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

export const partProvider: ResourceStateProvider = {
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

