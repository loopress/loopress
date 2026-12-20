import {declaredRmCommand} from '../../core/declared-type-command.js'
import {CPT_SPEC} from '../../core/declared-type-format.js'

export default declaredRmCommand(
  CPT_SPEC,
  'Stop registering a custom post type on WordPress (its posts are kept)',
  "Its posts are kept in the database, hidden until it's pushed again.",
)
