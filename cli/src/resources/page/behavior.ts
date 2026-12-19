import type {ResourceBehavior} from '../behavior.js'

import {pageStateProvider} from './state.js'
import {validatePages} from './validate.js'

// No materializer: a page rollback writes each page back with its PUT (`restorePages`, rollback.ts).
export const PAGE_BEHAVIOR = {
  state: pageStateProvider,
  validate: validatePages,
} as const satisfies ResourceBehavior
