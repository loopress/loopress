import {resourceRollbackCommand} from '../../core/rollback-command.js'
import {PLUGIN_BEHAVIOR} from '../../resources/dependencies/behavior.js'

export default resourceRollbackCommand('plugin', {
  description:
    'Restore plugins to a snapshot taken before a push',
  mirror: true,
  pathNoun: 'project (unused)',
  provider: PLUGIN_BEHAVIOR.state,
  ...PLUGIN_BEHAVIOR.rollback,
})
