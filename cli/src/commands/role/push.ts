import {declaredPushCommand} from '../../core/declared-type-command.js'
import {ROLE_SPEC} from '../../core/declared-type-format.js'

export default declaredPushCommand(
  ROLE_SPEC,
  'Push roles (roles/<slug>.json) to WordPress, never deletes one',
)
