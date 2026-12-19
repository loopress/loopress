import {resourceRollbackCommand} from '../../../core/rollback-command.js'

export default resourceRollbackCommand('theme-style', {
  description: "Restore the active theme's Global Styles to a snapshot taken automatically before an earlier `lps theme style push`",
  command: 'theme style',
  pathNoun: 'theme styles directory',
})
