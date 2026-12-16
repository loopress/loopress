import type {ResourceStateProvider} from '../lib/resource-state.js'

import {type LoopressLocalConfig} from '../utils/loopress-config.js'

// What the registries listing every resource need to know about one: metadata only. Behavior
// stays in the resource's own commands and in the family factories (`PhpFilesResource`,
// `DeclaredTypeSpec`), which a descriptor sits next to, not in place of.
export type ResourceDescriptor = {
  // What the site needs to hold it: `core` always can, `plugin` needs a plugin the site may lack
  // (checked in lib/capabilities.ts under `directory.kind`), `full` needs Loopress Full.
  availability: 'core' | 'full' | 'plugin'
  // Where its files live: `kind` is the key of every directory registry (`ResourceDirKind`),
  // `default` the directory under rootDir, `configKey` the loopress.json key overriding it.
  directory: {configKey: keyof LoopressLocalConfig; default: string; kind: string}
  // The `--only` / `--skip` id, the `lps <id>` topic, the state provider and snapshot name.
  id: string
  // The aggregate `lps push` step: its command and how its lines name the resource.
  push: {commandId: string; label: string}
  // How `lps diff`, the push preview and the snapshots read it.
  state: ResourceStateProvider
}
