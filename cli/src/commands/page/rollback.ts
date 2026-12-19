import {resourceRollbackCommand} from '../../lib/rollback-command.js'
import {restorePages} from '../../resources/page/rollback.js'

export default resourceRollbackCommand('page', {
  description: 'Restore static pages to a snapshot taken automatically before an earlier `lps page push` or `lps page rm`',
  pathNoun: 'pages directory',
  restore: restorePages,
})
