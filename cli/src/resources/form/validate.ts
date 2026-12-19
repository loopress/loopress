import {checkJsonDir, type ResourceValidator} from '../../lib/validate-files.js'

export const validateForms: ResourceValidator = (dir, problems) => checkJsonDir(dir, problems)
