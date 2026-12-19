import {resourceRollbackCommand} from '../../core/rollback-command.js'
import {COMPOSER_BEHAVIOR} from '../../resources/dependencies/behavior.js'

export default resourceRollbackCommand('composer', {
  description:
    "Restore the site's composer.json to a snapshot taken automatically before an earlier `lps composer push`, then run Composer on it. A package the push added is uninstalled. A downgrade needs --force: it does not undo database migrations.",
  mirror: true,
  pathNoun: 'project (unused)',
  provider: COMPOSER_BEHAVIOR.state,
  ...COMPOSER_BEHAVIOR.rollback,
})
