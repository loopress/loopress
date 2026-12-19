import type {ResourceValidator} from '../../lib/validate-files.js'

import {readLocalPages} from './format.js'

export const validatePages: ResourceValidator = async (dir, problems) => {
  const pages = await readLocalPages(dir)
  problems.push(...pages.problems)
  return pages.pages.length + pages.problems.length
}
