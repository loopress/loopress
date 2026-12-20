import {declaredRmCommand} from '../../core/declared-type-command.js'
import {TAXONOMY_SPEC} from '../../core/declared-type-format.js'

export default declaredRmCommand(
  TAXONOMY_SPEC,
  'Stop registering a taxonomy on WordPress (its terms are kept)',
  "Its terms are kept in the database, hidden until it's pushed again.",
)
