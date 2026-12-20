import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('cpt', {
  description: 'Restore custom post types to a snapshot taken before a push',
  pathNoun: 'cpt directory',
})
