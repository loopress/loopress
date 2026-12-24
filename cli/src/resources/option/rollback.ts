import {join} from 'node:path'
import {z} from 'zod'

import {type Materializer, writeJson} from '../../adapters/files/snapshot-files.js'
import {defaultReadonlyFor, type LocalOption, optionFileName, snapshotRefs} from './format.js'

const SNAPSHOT_OPTION = z.object({autoload: z.string(), value: z.unknown()})

// `value` is `{autoload, value}` (resources/option/state.ts deliberately drops `readonly`: it's a
// local policy flag with no WordPress counterpart). Restoring it as writable by default would
// silently lift that protection for a rollback that happens to include a dangerous option
// (siteurl, home, ...); defaulting to the same policy `option add` itself uses keeps a rolled-back
// option exactly as protected as a freshly tracked one, never less.
export const materializeOption: Materializer = async (id, value, dir, payload) => {
  const {autoload, value: optionValue} = SNAPSHOT_OPTION.parse(value)
  // Without its refs, the push would write a page path where WordPress expects the page's ID.
  const refs = snapshotRefs(payload).get(id)
  const local: LocalOption = {autoload, name: id, readonly: defaultReadonlyFor(id), ...(refs && {refs}), value: optionValue}
  await writeJson(join(dir, optionFileName(id)), local)
}
