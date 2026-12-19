import type {ResourceBehavior} from '../behavior.js'

import {materializeAcf} from './rollback.js'
import {acfStateProvider} from './state.js'
import {validateAcf} from './validate.js'

export const ACF_BEHAVIOR = {
  rollback: {materialize: materializeAcf},
  state: acfStateProvider,
  validate: validateAcf,
} as const satisfies ResourceBehavior
