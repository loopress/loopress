import {HOOK_FILES_RESOURCE, restorePhpFiles} from '../../core/php-files-command.js'
import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('hook', {
  description:
    'Restore hooks to a snapshot taken before a push',
  mirror: true,
  pathNoun: 'hooks directory',
  restore: restorePhpFiles(HOOK_FILES_RESOURCE),
})
