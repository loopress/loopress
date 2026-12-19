import {resourceRollbackCommand} from '../../../core/rollback-command.js'
import {TEMPLATE_BEHAVIOR} from '../../../resources/child-theme/behavior.js'
import {CHILD_THEME_RESOURCE} from '../../../resources/child-theme/rollback.js'
import {childThemeProvider} from '../../../resources/child-theme/state.js'

export default resourceRollbackCommand(CHILD_THEME_RESOURCE, {
  command: 'theme child',
  description:
    'Restore the Loopress child theme (templates, parts and theme CSS) to a snapshot taken automatically before an earlier `lps theme child push`. Like the push, it mirrors the snapshot: a template or part the push added is removed.',
  mirror: true,
  pathNoun: 'templates directory',
  provider: childThemeProvider,
  ...TEMPLATE_BEHAVIOR.rollback,
})
