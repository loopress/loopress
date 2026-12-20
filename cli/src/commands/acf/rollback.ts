import {resourceRollbackCommand} from '../../core/rollback-command.js'

const Command = resourceRollbackCommand('acf', {
  description: 'Restore ACF to a snapshot taken before a push',
  pathNoun: 'ACF directory',
})
Command.aliases = ['scf:rollback']

export default Command
