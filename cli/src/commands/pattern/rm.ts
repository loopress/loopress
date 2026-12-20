import {declaredRmCommand} from '../../core/declared-type-command.js'
import {PATTERN_SPEC} from '../../core/declared-type-format.js'

export default declaredRmCommand(
  PATTERN_SPEC,
  'Stop registering a block pattern on WordPress (inserted copies stay)',
  'A wp:pattern reference to it renders nothing until it is pushed again, copies already inserted in posts stay.',
)
