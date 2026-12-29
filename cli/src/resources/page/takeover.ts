import pMap from 'p-map'

import {isApplicative404, isNotFoundError, type WpClient} from '../../adapters/wordpress/wp-client.js'
import {isRecord} from '../../utils/narrow.js'
import {type Page, PAGES_ENDPOINT} from './format.js'

const TAKEOVERS_ENDPOINT = 'loopress/v1/page-takeovers'

// The slugs travel in the URL.
const SLUGS_PER_REQUEST = 50

// A page made outside Loopress, at the slug of a page file: what `lps page push --overwrite` takes over.
export type UnmanagedPage = {content: string; revision: string; slug: string; status: string; template: string; title: string}

// In a page state (and so in a rollback snapshot): `managed: false` tells it from a page of
// Loopress, and makes the rollback give it back instead of writing it.
export type UnmanagedState = Omit<UnmanagedPage, 'revision' | 'slug'> & {managed: false}

export function unmanagedState({content, status, template, title}: UnmanagedPage): UnmanagedState {
  return {content, managed: false, status, template, title}
}

export function isUnmanagedState(value: unknown): value is UnmanagedState {
  return isRecord(value) && value.managed === false
}

// Undefined when the plugin is too old to list them: it cannot give a page back either.
export async function readUnmanagedPages(wp: WpClient, slugs: string[]): Promise<undefined | UnmanagedPage[]> {
  const chunks = Array.from({length: Math.ceil(slugs.length / SLUGS_PER_REQUEST)}, (_, index) => slugs.slice(index * SLUGS_PER_REQUEST, (index + 1) * SLUGS_PER_REQUEST))
  try {
    const pages = await pMap(chunks, async (chunk) => wp.get<UnmanagedPage[]>(`${TAKEOVERS_ENDPOINT}?slugs=${chunk.join(',')}`), {concurrency: 2})
    return pages.flat()
  } catch (error) {
    if (isNotFoundError(error)) return undefined
    throw error
  }
}

// Undoes a takeover: the page goes back to what the snapshot holds, no longer managed.
export async function releasePage(wp: WpClient, slug: string, {content, status, template, title}: UnmanagedState): Promise<void> {
  try {
    await wp.post(`${PAGES_ENDPOINT}/${slug}/release`, {content, status, template, title})
  } catch (error) {
    // A bare 404 is the route missing, the plugin's own one a page that is gone.
    if (isNotFoundError(error) && !isApplicative404(error, 'Page not found')) {
      throw new Error(`The Loopress plugin of this site is too old to give back "${slug}", a page Loopress took over. Update it, then roll back again.`, {cause: error})
    }

    throw error
  }
}

const STATUS_WORDS: Record<string, string> = {future: 'scheduled', publish: 'published'}

const statusWord = (status: string) => STATUS_WORDS[status] ?? status

// `take over contact (published, will become draft)`: what a takeover changes besides the content.
export function describeTakeover(site: UnmanagedPage, file: Page): string {
  const from = statusWord(site.status)
  const to = statusWord(file.status)
  const changes = [
    from === to ? `stays ${to}` : `${from}, will become ${to}`,
    ...(site.title === file.title ? [] : [`title "${site.title}" will become "${file.title}"`]),
    ...(file.template === '' || site.template === file.template ? [] : [`template "${site.template || 'default'}" will become "${file.template}"`]),
  ]
  return `take over ${site.slug} (${changes.join(', ')})`
}
