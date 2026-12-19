import type {ResourceValidator} from '../../lib/validate-files.js'

import {readLocalBlocks} from './format.js'

export const validateBlocks: ResourceValidator = async (dir, problems) => {
  const blocks = await readLocalBlocks(dir)
  problems.push(...blocks.problems)
  return blocks.blocks.length
}
