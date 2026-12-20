import {declaredListCommand} from '../../core/declared-type-command.js'
import {ROLE_SPEC} from '../../core/declared-type-format.js'
import {pluralize} from '../../utils/pluralize.js'

export default declaredListCommand(
  ROLE_SPEC,
  'List user roles on WordPress and where each comes from',
  (count) => pluralize(count, 'user'),
)
