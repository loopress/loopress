import {resourceDiffCommand} from '../../../core/diff-command.js'

export default resourceDiffCommand('theme-style', {
  description:
    "Compare local Global Styles with WordPress",
  command: 'theme style',
  pathNoun: 'theme styles directory',
})
