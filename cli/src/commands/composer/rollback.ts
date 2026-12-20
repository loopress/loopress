import {resourceRollbackCommand} from '../../core/rollback-command.js'
import {COMPOSER_BEHAVIOR} from '../../resources/dependencies/behavior.js'

export default resourceRollbackCommand('composer', {
  description:
    "Restore composer.json to a snapshot taken before a push, then run Composer",
  mirror: true,
  pathNoun: 'project (unused)',
  provider: COMPOSER_BEHAVIOR.state,
  ...COMPOSER_BEHAVIOR.rollback,
})
