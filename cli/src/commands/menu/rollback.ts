import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('menu', {
  description: 'Restore menus and menu locations to a snapshot taken before a push',
  pathNoun: 'menus directory',
})
