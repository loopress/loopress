import {basename} from 'node:path'

import {checkJsonDir, fileProblem, type ResourceValidator} from '../../adapters/files/validate-files.js'
import {menuFileProblem} from './format.js'

// `menu-locations.json` sits in the menus directory and is not a menu.
export const validateMenus: ResourceValidator = (dir, problems) =>
  checkJsonDir(dir, problems, (raw, filePath) => {
    if (basename(filePath) === 'menu-locations.json') return
    const problem = fileProblem(menuFileProblem, raw)
    if (problem !== null) throw new Error(problem)
  })
