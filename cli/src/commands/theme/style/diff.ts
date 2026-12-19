import {resourceDiffCommand} from '../../../core/diff-command.js'

export default resourceDiffCommand('theme-style', {
  description:
    "Show what differs in the active block theme's Global Styles (Site Editor > Styles) between your local file and a WordPress environment, or between two environments",
  command: 'theme style',
  pathNoun: 'theme styles directory',
})
