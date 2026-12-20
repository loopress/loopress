import {withHiddenAliases} from '../../core/hidden-aliases.js'
import {API_FILES_RESOURCE, restorePhpFiles} from '../../core/php-files-command.js'
import {resourceRollbackCommand} from '../../core/rollback-command.js'

// `lps api` was renamed `lps route`: still accepted, the prerun hook warns. To remove at 1.0.
export default withHiddenAliases(
  resourceRollbackCommand('route', {
    description:
      'Restore REST routes to a snapshot taken before a push',
    mirror: true,
    pathNoun: 'route directory',
    restore: restorePhpFiles(API_FILES_RESOURCE),
  }),
  ['api:rollback'],
)
