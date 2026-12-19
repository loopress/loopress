import type {LoopressProjectConfiguration} from '../types/project-config.generated.js'

// What the registries listing every resource need to know about one: pure data, it imports no
// code. What the resource does (read, compare, validate, write back) is its `ResourceBehavior`
// (behavior.ts), which only the modules dispatching over every resource load.
export type ResourceDescriptor = {
  // What the site needs to hold it: `core` always can, `plugin` needs a plugin the site may lack,
  // `full` needs Loopress Full (both checked in adapters/wordpress/capabilities.ts under its id).
  availability: 'core' | 'full' | 'plugin'
  // Its directory: `default` under rootDir, unless loopress.json sets `configKey`. Its key in the
  // directory registries (`ResourceDirKind`) is its id. Absent when it is no directory: `plugin`
  // (loopress.json's `plugins`) and `composer` (composer.json and composer.lock at the root).
  directory?: {configKey: keyof LoopressProjectConfiguration; default: string}
  // The `--only` / `--skip` id, the `lps <id>` topic, the state provider and snapshot name.
  id: string
  // The aggregate `lps push` step: its command and how its lines name the resource. Absent when
  // another resource's step pushes it: `part` and `css` go with `template`, in the one child
  // theme PUT of `lps theme child push`.
  push?: {commandId: string; label: string}
}
