import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {type DeclaredTypeSpec, fileExtension, parseDeclaredFile, type RemoteDeclaredType} from '../../core/declared-type-format.js'

// Keyed by slug (the local file name), compared on the bare arguments: `revision` is push
// bookkeeping, never part of the file.
export function declaredTypeStateProvider(spec: DeclaredTypeSpec): ResourceStateProvider {
  return {
    dirKind: spec.dirKind,
    fileExtension: fileExtension(spec),
    async local(dir, onWarn) {
      const entries = await loadFiles<{args: Record<string, unknown>; slug: string}>(dir, {
        extension: fileExtension(spec),
        onSkip: onWarn,
        parse: (raw, filePath) => parseDeclaredFile(spec, filePath, raw),
      })

      return new Map(entries.map(({args, slug}) => [slug, args]))
    },
    async remote(wp) {
      const items = await wp.get<RemoteDeclaredType[]>(spec.endpoint)
      return new Map(items.map(({args, slug}) => [slug, args]))
    },
    resource: spec.cliName,
    title: spec.title,
  }
}
