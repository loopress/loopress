import {checkJsonDir, type ResourceValidator} from '../../adapters/files/validate-files.js'

// Recursive: one subdirectory per object type (acf/field-groups/*.json).
export const validateAcf: ResourceValidator = (dir, problems) => checkJsonDir(dir, problems)
