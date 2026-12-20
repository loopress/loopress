import {declaredPushCommand} from '../../core/declared-type-command.js'
import {PATTERN_SPEC} from '../../core/declared-type-format.js'

export default declaredPushCommand(
  PATTERN_SPEC,
  'Push block patterns (patterns/<slug>.html) to WordPress, never deletes one',
)
