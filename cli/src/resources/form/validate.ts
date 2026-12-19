import {checkJsonDir, type ResourceValidator} from '../../adapters/files/validate-files.js'

export const validateForms: ResourceValidator = (dir, problems) => checkJsonDir(dir, problems)
