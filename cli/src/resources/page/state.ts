import type {WpClient} from '../../adapters/wordpress/wp-client.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {formatPageProblems} from '../../adapters/files/html-files.js'
import {isRecord} from '../../utils/narrow.js'
import {type Page, PAGES_ENDPOINT, readLocalPages, type RemotePage} from './format.js'
import {isUnmanagedState, readUnmanagedPages, type UnmanagedPage, unmanagedState} from './takeover.js'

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

// What the state leaves out of the last read of a site: the revisions a push sends back with its
// writes, so a page is only written over the very version that read put in the rollback snapshot.
// `unmanaged` is undefined on a plugin too old to list those pages.
const lastReads = new WeakMap<WpClient, {managed: RemotePage[]; unmanaged: undefined | UnmanagedPage[]}>()

export function lastPageRead(wp: WpClient): undefined | {managed: RemotePage[]; unmanaged: undefined | UnmanagedPage[]} {
  return lastReads.get(wp)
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
  // A page Loopress does not manage is no outside change: the push asks before it takes one over.
  matchBaseline: (baseline, remote) =>
    new Map([
      ...[...baseline]
        .filter(([, page]) => !isUnmanagedState(page))
        .map(([slug, page]): [string, unknown] => {
          if (!isRecord(page)) return [slug, page]
          return [slug, Object.fromEntries(Object.entries(page).filter(([field]) => field !== 'content'))]
        }),
      ...[...remote].filter(([, page]) => isUnmanagedState(page)),
    ]),
  // The managed pages. With `ids`, also the unmanaged pages at those slugs: what a push would take
  // over, or what a rollback has already given back.
  async remote(wp, _onWarn, _dir, ids = []) {
    const pages = await wp.get<RemotePage[]>(PAGES_ENDPOINT)
    const state = new Map<string, unknown>(pages.map((page) => [page.slug, canonicalPage(page)]))
    const unmanaged = await readUnmanagedPages(wp, ids.filter((slug) => !state.has(slug)))
    for (const page of unmanaged ?? []) state.set(page.slug, unmanagedState(page))
    lastReads.set(wp, {managed: pages, unmanaged})
    return state
  },
  resource: 'page',
  title: 'Pages',
}
