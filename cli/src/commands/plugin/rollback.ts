import {resourceRollbackCommand} from '../../core/rollback-command.js'
import {PLUGIN_BEHAVIOR} from '../../resources/dependencies/behavior.js'

export default resourceRollbackCommand('plugin', {
  description:
    'Restore the plugins (versions and active state) to a snapshot taken automatically before an earlier `lps plugin push`. A plugin the push installed is uninstalled, one it uninstalled is reinstalled. A downgrade needs --force: it does not undo database migrations.',
  mirror: true,
  pathNoun: 'project (unused)',
  provider: PLUGIN_BEHAVIOR.state,
  ...PLUGIN_BEHAVIOR.rollback,
})
