import {resourceRollbackCommand} from '../../core/rollback-command.js'
import {PAGE_BEHAVIOR} from '../../resources/page/behavior.js'

export default resourceRollbackCommand('page', {
  description: 'Restore static pages to a snapshot taken automatically before an earlier `lps page push` or `lps page rm`',
  pathNoun: 'pages directory',
  ...PAGE_BEHAVIOR.rollback,
})
