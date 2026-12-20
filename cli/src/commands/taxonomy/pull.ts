import {declaredPullCommand} from '../../core/declared-type-command.js'
import {TAXONOMY_SPEC} from '../../core/declared-type-format.js'

export default declaredPullCommand(
  TAXONOMY_SPEC,
  'Pull the taxonomies Loopress manages from WordPress (never terms)',
)
