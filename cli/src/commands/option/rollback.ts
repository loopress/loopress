import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('option', {
  description: 'Restore tracked options to a snapshot taken before a push',
  pathNoun: 'options directory',
})
