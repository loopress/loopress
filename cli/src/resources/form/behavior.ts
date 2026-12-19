import type {ResourceBehavior} from '../behavior.js'

import {materializeForm} from './rollback.js'
import {formStateProvider} from './state.js'
import {validateForms} from './validate.js'

export const FORM_BEHAVIOR = {
  rollback: materializeForm,
  state: formStateProvider,
  validate: validateForms,
} as const satisfies ResourceBehavior
