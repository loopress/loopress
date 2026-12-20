import {resourceDiffCommand} from '../../core/diff-command.js'

const Command = resourceDiffCommand('acf', {
  description:
    'Compare local ACF field groups, post types, taxonomies and options pages with WordPress',
  pathNoun: 'ACF directory',
})
Command.aliases = ['scf:diff']

export default Command
