import {declaredPullCommand} from '../../core/declared-type-command.js'
import {PATTERN_SPEC} from '../../core/declared-type-format.js'

export default declaredPullCommand(
  PATTERN_SPEC,
  'Pull the block patterns Loopress manages from WordPress',
)
