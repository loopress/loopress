import {resourceRollbackCommand} from '../../../core/rollback-command.js'

export default resourceRollbackCommand('theme-style', {
  description: "Restore Global Styles to a snapshot taken before a push",
  command: 'theme style',
  pathNoun: 'theme styles directory',
})
