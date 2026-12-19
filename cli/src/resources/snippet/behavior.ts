import type {ResourceBehavior} from '../behavior.js'

import {materializeSnippet} from './rollback.js'
import {snippetStateProvider} from './state.js'
import {validateSnippets} from './validate.js'

export const SNIPPET_BEHAVIOR = {
  rollback: {materialize: materializeSnippet},
  state: snippetStateProvider,
  validate: validateSnippets,
} as const satisfies ResourceBehavior
