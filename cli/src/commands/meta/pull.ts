import {declaredPullCommand} from '../../core/declared-type-command.js'
import {META_SPEC} from '../../core/declared-type-format.js'

export default declaredPullCommand(
  META_SPEC,
  'Pull the post meta keys Loopress manages from WordPress (never values)',
)
