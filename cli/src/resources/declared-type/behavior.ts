import type {ResourceBehavior} from '../behavior.js'

import {CPT_SPEC, type DeclaredTypeSpec, META_SPEC, PATTERN_SPEC, ROLE_SPEC, TAXONOMY_SPEC} from '../../utils/declared-type-format.js'
import {declaredTypeMaterializer} from './rollback.js'
import {declaredTypeStateProvider} from './state.js'
import {declaredTypeValidator} from './validate.js'

// The behavior of a resource of the declared-type family, from its spec.
export function declaredTypeBehavior(spec: DeclaredTypeSpec) {
  return {rollback: {materialize: declaredTypeMaterializer(spec)}, state: declaredTypeStateProvider(spec), validate: declaredTypeValidator(spec)} satisfies ResourceBehavior
}

export const CPT_BEHAVIOR = declaredTypeBehavior(CPT_SPEC)
export const TAXONOMY_BEHAVIOR = declaredTypeBehavior(TAXONOMY_SPEC)
export const META_BEHAVIOR = declaredTypeBehavior(META_SPEC)
export const ROLE_BEHAVIOR = declaredTypeBehavior(ROLE_SPEC)
export const PATTERN_BEHAVIOR = declaredTypeBehavior(PATTERN_SPEC)
