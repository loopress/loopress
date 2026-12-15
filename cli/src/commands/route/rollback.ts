import {withHiddenAliases} from '../../lib/hidden-aliases.js'
<<<<<<< Updated upstream
import {API_FILES_RESOURCE, restorePhpFiles} from '../../lib/php-files-command.js'
=======
>>>>>>> Stashed changes
import {resourceRollbackCommand} from '../../lib/rollback-command.js'

// `lps api` was renamed `lps route`: still accepted, the prerun hook warns. To remove at 1.0.
export default withHiddenAliases(
  resourceRollbackCommand('route', {
<<<<<<< Updated upstream
    description:
      'Restore REST route files to a snapshot taken automatically before an earlier `lps route push`. Like the push, it mirrors the snapshot: a route file the push added is deleted.',
    mirror: true,
    pathNoun: 'route directory',
    restore: restorePhpFiles(API_FILES_RESOURCE),
=======
    description: 'Restore REST route files to a snapshot taken automatically before an earlier `lps route push`',
    pathNoun: 'route directory',
>>>>>>> Stashed changes
  }),
  ['api:rollback'],
)
