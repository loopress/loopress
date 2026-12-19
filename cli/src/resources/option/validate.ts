import {checkJsonDir, type ResourceValidator} from '../../adapters/files/validate-files.js'
import {parseLocalOption} from './format.js'

// Same reader `option push` uses: a file missing "name", "autoload" or "value" is skipped there
// with a warning, so it's a problem here.
export const validateOptions: ResourceValidator = (dir, problems) => checkJsonDir(dir, problems, parseLocalOption)
