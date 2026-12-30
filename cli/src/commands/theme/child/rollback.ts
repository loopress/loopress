import {resourceRollbackCommand} from '../../../core/rollback-command.js'
import {TEMPLATE_BEHAVIOR} from '../../../resources/child-theme/behavior.js'
import {CHILD_THEME_RESOURCE} from '../../../resources/child-theme/rollback.js'
import {childThemeProvider} from '../../../resources/child-theme/state.js'

export default resourceRollbackCommand(CHILD_THEME_RESOURCE, {
  command: 'theme child',
  description:
    'Restore the child theme to a snapshot taken before a push',
  mirror: true,
  pathNoun: 'templates directory',
  provider: childThemeProvider,
  skipsBrokenChildTheme: true,
  ...TEMPLATE_BEHAVIOR.rollback,
})
