import {declaredPushCommand} from '../../core/declared-type-command.js'
import {TAXONOMY_SPEC} from '../../core/declared-type-format.js'

export default declaredPushCommand(
  TAXONOMY_SPEC,
  'Push taxonomies (taxonomies/<slug>.json) to WordPress (never terms, never deletes)',
)
