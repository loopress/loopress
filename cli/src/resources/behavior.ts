import type {ResourceStateProvider} from '../lib/resource-state-provider.js'
import type {Materializer} from '../lib/snapshot-files.js'
import type {ResourceValidator} from '../lib/validate-files.js'

// What a resource does in the modules that dispatch over every resource. Separate from its
// descriptor (descriptor.ts, pure data): loading the list of descriptors never loads this code.
export type ResourceBehavior = {
  // Writes a snapshot entry back to files, for `lps rollback` (lib/rollback-materialize.ts).
  rollback: Materializer
  // How `lps diff`, the push preview and the snapshots read it (lib/resource-state.ts).
  state: ResourceStateProvider
  // Its part of `lps validate` (lib/validate-local.ts).
  validate: ResourceValidator
}
