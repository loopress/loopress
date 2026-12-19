import type {ResourceBehavior} from '../behavior.js'

import {restoreChildTheme} from './rollback.js'
import {partProvider, templateProvider} from './state.js'
import {validateTemplates} from './validate.js'

// The child theme is restored in one PUT (`lps theme child rollback`), so its rollback, and its
// validation, sit under `template`: part and css have none of their own (see ResourceBehavior).
export const TEMPLATE_BEHAVIOR = {
  rollback: {restore: restoreChildTheme},
  state: templateProvider,
  validate: validateTemplates,
} as const satisfies ResourceBehavior

export const PART_BEHAVIOR = {
  state: partProvider,
} as const satisfies ResourceBehavior

export const CSS_BEHAVIOR = {} as const satisfies ResourceBehavior
