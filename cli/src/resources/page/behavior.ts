import type {ResourceBehavior} from '../behavior.js'

import {restorePages} from './rollback.js'
import {pageStateProvider} from './state.js'
import {validatePages} from './validate.js'

// A page rollback writes each page back with its PUT, its push takes a slug, not a directory.
export const PAGE_BEHAVIOR = {
  rollback: {restore: restorePages},
  state: pageStateProvider,
  validate: validatePages,
} as const satisfies ResourceBehavior
