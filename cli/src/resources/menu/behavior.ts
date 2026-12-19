import type {ResourceBehavior} from '../behavior.js'

import {materializeMenu} from './rollback.js'
import {menuStateProvider} from './state.js'
import {validateMenus} from './validate.js'

export const MENU_BEHAVIOR = {
  rollback: {materialize: materializeMenu},
  state: menuStateProvider,
  validate: validateMenus,
} as const satisfies ResourceBehavior
