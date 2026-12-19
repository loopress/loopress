import type {ResourceBehavior} from '../behavior.js'

import {materializeOption} from './rollback.js'
import {optionStateProvider} from './state.js'
import {validateOptions} from './validate.js'

export const OPTION_BEHAVIOR = {
  rollback: {materialize: materializeOption},
  state: optionStateProvider,
  validate: validateOptions,
} as const satisfies ResourceBehavior
