import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('block', {
  description: 'Restore dynamic blocks to a snapshot taken before a push',
  pathNoun: 'blocks directory',
})
