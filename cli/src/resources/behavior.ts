import type {Materializer} from '../adapters/files/snapshot-files.js'
import type {ConfigValidator, ResourceValidator} from '../adapters/files/validate-files.js'
import type {RollbackDowngrades, RollbackRestore} from '../core/rollback-command.js'
import type {ResourceStateProvider} from '../ports/resource-state-provider.js'

// How `lps <resource> rollback` writes a snapshot back. `materialize`: to files, in the layout its
// pull writes, then its own push runs on them (core/rollback-materialize.ts). `restore`: straight
// to the site, for a push that takes no directory (pages push by slug, the child theme in one
// PUT, plugins and Composer through the site's Composer); `downgrades` names the versions a
// restore would downgrade, for the ones installing packages.
export type ResourceRollback = {downgrades?: RollbackDowngrades; restore: RollbackRestore} | {materialize: Materializer}

// What a resource does in the modules that dispatch over every resource. Separate from its
// descriptor (descriptor.ts, pure data): loading the list of descriptors never loads this code.
// Only how to read, compare and write back one item: what a write is allowed to do (the plan, the
// skips, the outside-edit guard, the snapshot first) is decided in core/, once for every resource.
export type ResourceBehavior = {
  // Absent for `part` and `css`: they have no snapshot of their own, template's child theme
  // snapshot holds them, and `lps theme child rollback` restores the three at once.
  rollback?: ResourceRollback
  // How `lps diff`, the push preview and the snapshots read it (core/resource-state.ts). Absent for
  // `css`: nothing reads it back from the local files, the child theme snapshot keeps its hashes.
  state?: ResourceStateProvider
  // Its part of `lps validate` (core/validate-local.ts), on the files of its directory. Absent for
  // `part`, checked with the templates by template's, and `css`, which `lps validate` never read.
  validate?: ResourceValidator
  // Its part of `lps validate` for a resource kept outside a directory: `plugin` (loopress.json's
  // `plugins`) and `composer` (composer.json at the project root).
  validateConfig?: ConfigValidator
}
