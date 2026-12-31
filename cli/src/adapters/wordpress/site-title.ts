import got from 'got'

import {isRecord} from '../../utils/narrow.js'
import {decodeEntities} from './wp-client.js'
import {REQUEST_TIMEOUT_MS} from './wp-site-diagnostic.js'

// The site title, from the public REST index. Undefined when the index cannot be read or the title
// is empty: it is only a default to offer, never a reason to stop.
export async function fetchSiteTitle(siteUrl: string): Promise<string | undefined> {
  try {
    const index = await got.get(`${siteUrl}/wp-json/`, {timeout: {request: REQUEST_TIMEOUT_MS}}).json<unknown>()
    if (!isRecord(index) || typeof index.name !== 'string') return undefined
    // WordPress stores the title escaped (`Tom &amp; Jerry`).
    return decodeEntities(index.name).trim() || undefined
  } catch {
    return undefined
  }
}
