import {declaredPushCommand} from '../../core/declared-type-command.js'
import {CPT_SPEC} from '../../core/declared-type-format.js'

export default declaredPushCommand(
  CPT_SPEC,
  'Push custom post types (cpt/<slug>.json) to WordPress, never deletes one',
)
