import {declaredPullCommand} from '../../core/declared-type-command.js'
import {ROLE_SPEC} from '../../core/declared-type-format.js'

export default declaredPullCommand(
  ROLE_SPEC,
  'Pull the roles Loopress manages from WordPress',
)
