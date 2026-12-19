import type {ResourceValidator} from '../../adapters/files/validate-files.js'

import {readLocalTemplates} from './format.js'

// Templates and parts in one pass: a template's parts are checked against the parts directory.
export const validateTemplates: ResourceValidator = async (dir, problems, dirOf) => {
  const templates = await readLocalTemplates(dir, dirOf('part'))
  problems.push(...templates.problems)
  return templates.templates.length + templates.parts.length + templates.problems.length
}
