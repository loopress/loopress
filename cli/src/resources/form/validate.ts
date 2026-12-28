import {checkJsonDir, fileProblem, type ResourceValidator} from '../../adapters/files/validate-files.js'
import {formKeysWarning} from './format.js'

export const validateForms: ResourceValidator = (dir, problems, _dirOf, warnings) =>
  checkJsonDir(dir, problems, (raw, file) => {
    const message = fileProblem((data) => formKeysWarning(data) ?? null, raw)
    if (message) warnings?.push({file, message})
  })
