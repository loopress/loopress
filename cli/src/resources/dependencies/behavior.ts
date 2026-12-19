import type {ResourceBehavior} from '../behavior.js'

import {composerDowngrades, composerProvider, packageDowngrades, pluginLockProvider, restoreComposer, restorePlugins} from './lockfile.js'
import {validateComposer, validatePlugins} from './validate.js'

// Their rollback syncs the site's Composer back to the snapshot's versions (lockfile.ts). Their
// state is what that rollback compares, not a `lps diff` provider: `lps diff` compares Composer
// on its own and plugins not at all. The theme version push shares this rollback but is no
// resource id: it is no `lps push` step (installing themes is `lps theme push`'s call).
export const PLUGIN_BEHAVIOR = {
  rollback: {downgrades: packageDowngrades, restore: restorePlugins},
  state: pluginLockProvider,
  validateConfig: validatePlugins,
} as const satisfies ResourceBehavior

export const COMPOSER_BEHAVIOR = {
  rollback: {downgrades: composerDowngrades, restore: restoreComposer},
  state: composerProvider,
  validateConfig: validateComposer,
} as const satisfies ResourceBehavior
