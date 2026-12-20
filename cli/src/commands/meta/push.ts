import {declaredPushCommand} from '../../core/declared-type-command.js'
import {META_SPEC} from '../../core/declared-type-format.js'

export default declaredPushCommand(
  META_SPEC,
  'Push post meta keys to WordPress (never values, never deletes)',
)
