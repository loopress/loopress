import type {ResourceBehavior} from '../behavior.js'

import {materializeBlock} from './rollback.js'
import {blockStateProvider} from './state.js'
import {validateBlocks} from './validate.js'

export const BLOCK_BEHAVIOR = {
  rollback: {materialize: materializeBlock},
  state: blockStateProvider,
  validate: validateBlocks,
} as const satisfies ResourceBehavior
