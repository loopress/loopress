import type {ResourceDescriptor} from '../descriptor.js'

// The declared-type family: one file per `register_*()` call. Its spec (`DeclaredTypeSpec`,
// utils/declared-type-format.ts) takes its id and directory from here.
function declaredTypeDescriptor<const Id extends string>(
  id: Id,
  directory: NonNullable<ResourceDescriptor['directory']>,
  label: string,
  availability: 'core' | 'full' = 'core',
) {
  return {availability, directory, id, push: {commandId: `${id}:push`, label}} as const satisfies ResourceDescriptor
}

export const CPT = declaredTypeDescriptor('cpt', {configKey: 'cptDir', default: 'cpt'}, 'post types')
export const TAXONOMY = declaredTypeDescriptor('taxonomy', {configKey: 'taxonomyDir', default: 'taxonomies'}, 'taxonomies')
export const META = declaredTypeDescriptor('meta', {configKey: 'metaDir', default: 'meta'}, 'post meta')
export const ROLE = declaredTypeDescriptor('role', {configKey: 'roleDir', default: 'roles'}, 'roles')
// Block patterns are a feature of Loopress Full.
export const PATTERN = declaredTypeDescriptor('pattern', {configKey: 'patternDir', default: 'patterns'}, 'patterns', 'full')
