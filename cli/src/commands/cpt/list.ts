import {declaredListCommand} from '../../core/declared-type-command.js'
import {CPT_SPEC} from '../../core/declared-type-format.js'

export default declaredListCommand(
  CPT_SPEC,
  'List post types on WordPress and where each comes from',
  (count) => `${count} published`,
)
