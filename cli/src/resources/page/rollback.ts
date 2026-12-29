import pMap from 'p-map'

import type {RollbackRestore} from '../../core/rollback-command.js'

import {isRecord} from '../../utils/narrow.js'
import {PAGES_ENDPOINT} from './format.js'
import {isUnmanagedState, releasePage} from './takeover.js'

// `page push` takes a slug, not a directory, so the snapshot is written back page by page with
// the same PUT. `adopt`: like the --overwrite a delegated push gets, the outside change check already asked.
// A page the push took over is given back as it was, no longer managed: first, so a plugin too old
// for that stops the rollback before it writes anything.
// `restore`: brings a page trashed by `lps page rm` back from the trash first.
export const restorePages: RollbackRestore = async ({ids, snapshot, wp}) => {
  const taken = ids.filter((slug) => isUnmanagedState(snapshot.beforeState[slug]))
  await pMap([...taken, ...ids.filter((slug) => !taken.includes(slug))], async (slug) => {
    const page = snapshot.beforeState[slug]
    if (!isRecord(page)) throw new Error(`Snapshot entry "${slug}" is not an object.`)
    if (isUnmanagedState(page)) {
      await releasePage(wp, slug, page)
      return
    }

    // A header field equal to its default is left out of the snapshot (resources/page/state.ts's canonicalPage).
    await wp.put(PAGES_ENDPOINT, {fullWidth: false, hideTitle: false, template: '', ...page, adopt: true, restore: true, slug})
  }, {concurrency: 1})
}
