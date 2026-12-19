import type {ResourceBehavior} from '../behavior.js'

import {appProvider, restoreApps} from './snapshot.js'
import {validateApps} from './validate.js'

export const APP_BEHAVIOR = {
  rollback: {restore: restoreApps},
  state: appProvider,
  validate: validateApps,
} as const satisfies ResourceBehavior
