import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('role', {
  description: 'Restore roles to a snapshot taken before a push',
  pathNoun: 'roles directory',
})
