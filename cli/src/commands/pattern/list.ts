import {declaredListCommand} from '../../core/declared-type-command.js'
import {PATTERN_SPEC} from '../../core/declared-type-format.js'

export default declaredListCommand(
  PATTERN_SPEC,
  'List block patterns on WordPress and where each comes from',
  () => '',
)
