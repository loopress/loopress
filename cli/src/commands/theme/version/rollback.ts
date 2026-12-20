import {resourceRollbackCommand} from '../../../core/rollback-command.js'
import {packageDowngrades, restoreThemes, themeLockProvider} from '../../../resources/dependencies/lockfile.js'

export default resourceRollbackCommand('theme-version', {
  command: 'theme version',
  description:
    'Restore theme versions to a snapshot taken before a push',
  downgrades: packageDowngrades,
  mirror: true,
  pathNoun: 'project (unused)',
  provider: themeLockProvider,
  restore: restoreThemes,
})
