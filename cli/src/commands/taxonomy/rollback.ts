import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('taxonomy', {
  description: 'Restore taxonomies to a snapshot taken before a push',
  pathNoun: 'taxonomies directory',
})
