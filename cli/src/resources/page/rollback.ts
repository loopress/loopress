import pMap from 'p-map'

import type {RollbackRestore} from '../../core/rollback-command.js'

import {isRecord} from '../../utils/narrow.js'
import {PAGES_ENDPOINT} from './format.js'

// `page push` takes a slug, not a directory, so the snapshot is written back page by page with
// the same PUT. `adopt`: like the --overwrite a delegated push gets, the outside change check already asked.
// `restore`: brings a page trashed by `lps page rm` back from the trash first.
export const restorePages: RollbackRestore = async ({ids, snapshot, wp}) => {
  await pMap(ids, async (slug) => {
    const page = snapshot.beforeState[slug]
    if (!isRecord(page)) throw new Error(`Snapshot entry "${slug}" is not an object.`)
    // A header field equal to its default is left out of the snapshot (resources/page/state.ts's canonicalPage).
    await wp.put(PAGES_ENDPOINT, {fullWidth: false, hideTitle: false, template: '', ...page, adopt: true, restore: true, slug})
  }, {concurrency: 1})
}
