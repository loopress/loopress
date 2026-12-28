import {resolve} from 'node:path'

import {readLastSeen} from '../adapters/state/last-seen.js'

// How a push names the objects the site holds and the project no longer does: a push is additive,
// so it says what it leaves in place and how to delete it.
export type LeftOnSite = {
  // Which site ids this push compares (`lps acf push --type`). All of them when unset.
  covers?: (id: string) => boolean
  // What names one item, its id when unset.
  label?: (id: string, value: unknown) => string
  noun: string
  plural: string
  // The CLI topic whose `rm` deletes one. Unset: only wp-admin can.
  rm?: string
}

export function leftOnSiteMessage({env, ids, names, noun, plural, rm}: {env?: string | undefined; ids: string[]; names: string[]; noun: string; plural: string; rm?: string | undefined}): string {
  const one = ids.length === 1
  const them = one ? 'it' : 'them'
  const target = one ? ids[0] : '<slug>'
  const envFlag = env ? ` --env ${env}` : ''
  const how = rm === undefined ? `Delete ${them} in wp-admin` : `Remove ${them} with \`lps ${rm} rm ${target}${envFlag}\``
  return `Left ${ids.length} ${one ? noun : plural} in place, not present locally: ${names.join(', ')}. ${how}.`
}

// What this machine last saw of a resource on an environment: what tells a project whose last file
// was deleted from one that never used the resource. Empty when nothing can be read.
export async function seenKeys(rootDir: string, resource: string, environment: string): Promise<Set<string>> {
  try {
    const seen = await readLastSeen(resolve(process.cwd(), rootDir), resource, environment)
    return seen?.keys ?? new Set()
  } catch {
    return new Set()
  }
}
