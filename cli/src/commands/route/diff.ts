import {resourceDiffCommand} from '../../core/diff-command.js'
import {withHiddenAliases} from '../../core/hidden-aliases.js'

// `lps api` was renamed `lps route`: still accepted, the prerun hook warns. To remove at 1.0.
export default withHiddenAliases(
  resourceDiffCommand('route', {
    description:
      'Show what differs in REST route files between your local files and a WordPress environment, or between two environments',
    pathNoun: 'route directory',
  }),
  ['api:diff'],
)
