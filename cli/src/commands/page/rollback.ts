import {resourceRollbackCommand} from '../../core/rollback-command.js'
import {PAGE_BEHAVIOR} from '../../resources/page/behavior.js'

export default resourceRollbackCommand('page', {
  description: 'Restore pages to a snapshot taken before a push or rm',
  pathNoun: 'pages directory',
  ...PAGE_BEHAVIOR.rollback,
})
