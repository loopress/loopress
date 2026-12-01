import {API_FILES_RESOURCE, restorePhpFiles} from '../../lib/php-files-command.js'
import {resourceRollbackCommand} from '../../lib/rollback-command.js'

export default resourceRollbackCommand('api', {
  description:
    'Restore API route files to a snapshot taken automatically before an earlier `lps api push`. Like the push, it mirrors the snapshot: a route file the push added is deleted.',
  mirror: true,
  pathNoun: 'api directory',
  restore: restorePhpFiles(API_FILES_RESOURCE),
})
