import {resourceRollbackCommand} from '../../core/rollback-command.js'
import {APP_RESOURCE, appProvider, createdApps, matchBrokenApps, restoreApps} from '../../resources/app/snapshot.js'

export default resourceRollbackCommand(APP_RESOURCE, {
  description:
    'Restore single-page apps to a snapshot taken before a push',
  matchExpected: matchBrokenApps,
  pathNoun: 'apps directory',
  provider: appProvider,
  removable: createdApps,
  restore: restoreApps,
})
