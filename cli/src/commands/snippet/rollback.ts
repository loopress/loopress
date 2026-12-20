import {resourceRollbackCommand} from '../../core/rollback-command.js'

export default resourceRollbackCommand('snippet', {
  description: 'Restore snippets to a snapshot taken before a push',
  pathNoun: 'snippets directory',
})
