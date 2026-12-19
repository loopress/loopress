import type {ResourceBehavior} from '../behavior.js'

import {materializePhpFile} from './rollback.js'
import {API_FILES_RESOURCE, HOOK_FILES_RESOURCE, type PhpFilesResource} from './spec.js'
import {phpFilesStateProvider} from './state.js'
import {phpFilesValidator} from './validate.js'

// The behavior of a resource of the PHP files family, from its spec.
export function phpFilesBehavior(spec: PhpFilesResource) {
  return {rollback: {materialize: materializePhpFile}, state: phpFilesStateProvider(spec), validate: phpFilesValidator(spec)} satisfies ResourceBehavior
}

export const ROUTE_BEHAVIOR = phpFilesBehavior(API_FILES_RESOURCE)
export const HOOK_BEHAVIOR = phpFilesBehavior(HOOK_FILES_RESOURCE)
