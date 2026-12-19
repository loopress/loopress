import type {ResourceBehavior} from '../behavior.js'

import {materializeThemeStyles} from './rollback.js'
import {themeStylesStateProvider} from './state.js'
import {validateThemeStyles} from './validate.js'

export const THEME_STYLE_BEHAVIOR = {
  rollback: {materialize: materializeThemeStyles},
  state: themeStylesStateProvider,
  validate: validateThemeStyles,
} as const satisfies ResourceBehavior
