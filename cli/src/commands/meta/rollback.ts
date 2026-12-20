import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('meta', {
  description: 'Restore post meta keys to a snapshot taken before a push',
  pathNoun: 'meta directory',
})
