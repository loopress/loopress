import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('form', {
  description: 'Restore forms to a snapshot taken before a push',
  pathNoun: 'forms directory',
})
