import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('pattern', {
  description: 'Restore block patterns to a snapshot taken before a push',
  pathNoun: 'patterns directory',
})
