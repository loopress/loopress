import {checkJsonDir, fileProblem, type ResourceValidator} from '../../adapters/files/validate-files.js'
import {globalStylesFileProblem, THEME_STYLES_FILE_SUFFIX} from './format.js'

export const validateThemeStyles: ResourceValidator = (dir, problems) =>
  checkJsonDir(dir, problems, (raw, filePath) => {
    if (!filePath.endsWith(THEME_STYLES_FILE_SUFFIX)) return
    const problem = fileProblem(globalStylesFileProblem, raw)
    if (problem !== null) throw new Error(problem)
  })
