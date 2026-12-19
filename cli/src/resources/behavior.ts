import type {ResourceStateProvider} from '../lib/resource-state-provider.js'
import type {Materializer} from '../lib/snapshot-files.js'
import type {ResourceValidator} from '../lib/validate-files.js'

// What a resource does in the modules that dispatch over every resource. Separate from its
// descriptor (descriptor.ts, pure data): loading the list of descriptors never loads this code.
// Only how to read, compare and write back one item: what a write is allowed to do (the plan, the
// skips, the outside-edit guard, the snapshot first) is decided in core/, once for every resource.
export type ResourceBehavior = {
  // Writes a snapshot entry back to files, for `lps rollback` (lib/rollback-materialize.ts).
  // Absent when its rollback command writes the snapshot back to the site itself (page).
  rollback?: Materializer
  // How `lps diff`, the push preview and the snapshots read it (lib/resource-state.ts).
  state: ResourceStateProvider
  // Its part of `lps validate` (lib/validate-local.ts).
  validate: ResourceValidator
}
