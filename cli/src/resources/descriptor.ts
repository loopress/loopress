import type {LoopressProjectConfiguration} from '../types/project-config.generated.js'

// What the registries listing every resource need to know about one: pure data, it imports no
// code. Behavior stays in the resource's own commands, in the family factories (`PhpFilesResource`,
// `DeclaredTypeSpec`), which a descriptor sits next to, not in place of, and in its
// `ResourceBehavior` (behavior.ts), which only the dispatching modules load.
export type ResourceDescriptor = {
  // What the site needs to hold it: `core` always can, `plugin` needs a plugin the site may lack
  // (checked in lib/capabilities.ts under `directory.kind`), `full` needs Loopress Full.
  availability: 'core' | 'full' | 'plugin'
  // Where its files live: `kind` is the key of every directory registry (`ResourceDirKind`),
  // `default` the directory under rootDir, `configKey` the loopress.json key overriding it.
  directory: {configKey: keyof LoopressProjectConfiguration; default: string; kind: string}
  // The `--only` / `--skip` id, the `lps <id>` topic, the state provider and snapshot name.
  id: string
  // The aggregate `lps push` step: its command and how its lines name the resource.
  push: {commandId: string; label: string}
}
