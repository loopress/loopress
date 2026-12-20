import {declaredRmCommand} from '../../core/declared-type-command.js'
import {META_SPEC} from '../../core/declared-type-format.js'

export default declaredRmCommand(
  META_SPEC,
  'Stop registering the meta keys of a post type (values are kept)',
  "Their values are kept in the database, hidden until it's pushed again.",
)
