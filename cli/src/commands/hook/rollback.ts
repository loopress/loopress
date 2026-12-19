import {HOOK_FILES_RESOURCE, restorePhpFiles} from '../../core/php-files-command.js'
import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('hook', {
  description:
    'Restore hook files to a snapshot taken automatically before an earlier `lps hook push`. Like the push, it mirrors the snapshot: a hook file the push added is deleted.',
  mirror: true,
  pathNoun: 'hooks directory',
  restore: restorePhpFiles(HOOK_FILES_RESOURCE),
})
