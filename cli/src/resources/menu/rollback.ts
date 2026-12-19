import {join} from 'node:path'

import {type Materializer, snapshotRecord, writeJson} from '../../adapters/files/snapshot-files.js'
import {getMenuSlug} from './format.js'

// ids are 'menu-locations' or `menu/<slug>` (see resource-state.ts's menuProvider).
export const materializeMenu: Materializer = async (id, value, dir) => {
  if (id === 'menu-locations') {
    await writeJson(join(dir, 'menu-locations.json'), value)
    return
  }

  const data = snapshotRecord(id, value)
  const slug = getMenuSlug(data) ?? id.slice('menu/'.length)
  await writeJson(join(dir, `${slug}.json`), data)
}
