import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {formatPageProblems} from '../../adapters/files/html-files.js'
import {isRecord} from '../../utils/narrow.js'
import {type Page, PAGES_ENDPOINT, readLocalPages, type RemotePage} from './format.js'

// Keyed by slug (the page's identity on both sides). `link` is server-derived and never
// compared. A local problem (a `.php` in pages/, a bad header) fails the whole resource rather
// than hiding that page, the same stop-everything stance as `page push`.
// The header fields are compared too, so a rollback puts them back, but only when they differ
// from the header's defaults: a page with the default header reads the same as in a snapshot
// written before they were compared.
// `content` only exists when something else wrote the page's post_content, which a push blanks: a
// file never has any, so it always shows as a difference.
function canonicalPage(page: Page & {content?: string}): Record<string, unknown> {
  return {
    ...(page.content && {content: page.content}),
    ...(page.fullWidth && {fullWidth: true}),
    ...(page.hideTitle && {hideTitle: true}),
    html: page.html,
    status: page.status,
    ...(page.template && {template: page.template}),
    title: page.title,
  }
}

export const pageStateProvider: ResourceStateProvider = {
  dirKind: 'page',
  async local(dir) {
    const {pages, problems} = await readLocalPages(dir)
    if (problems.length > 0) throw new Error(formatPageProblems(problems))
    return new Map(pages.map((page) => [page.slug, canonicalPage(page)]))
  },
  // Having seen a post_content (a pull, a rollback, a push of another page) does not allow a push
  // to blank it: left out of the baseline, it always counts as an outside change.
  matchBaseline: (baseline) =>
    new Map(
      [...baseline].map(([slug, page]) => {
        if (!isRecord(page)) return [slug, page]
        return [slug, Object.fromEntries(Object.entries(page).filter(([field]) => field !== 'content'))]
      }),
    ),
  async remote(wp) {
    const pages = await wp.get<RemotePage[]>(PAGES_ENDPOINT)
    return new Map(pages.map((page) => [page.slug, canonicalPage(page)]))
  },
  resource: 'page',
  title: 'Pages',
}
