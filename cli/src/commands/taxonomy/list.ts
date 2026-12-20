import {declaredListCommand} from '../../core/declared-type-command.js'
import {TAXONOMY_SPEC} from '../../core/declared-type-format.js'
import {pluralize} from '../../utils/pluralize.js'

export default declaredListCommand(
  TAXONOMY_SPEC,
  'List taxonomies on WordPress and where each comes from',
  (count) => pluralize(count, 'term'),
)
