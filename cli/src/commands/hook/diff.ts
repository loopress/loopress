import {resourceDiffCommand} from '../../core/diff-command.js'

export default resourceDiffCommand('hook', {
  description: 'Compare local hooks with WordPress',
  pathNoun: 'hooks directory',
})
