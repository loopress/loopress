import {DiffCommand, type DiffJson} from '../../../core/diff-command.js'
import {getResourceStateProvider} from '../../../core/resource-state.js'

export default class Diff extends DiffCommand {
  static override description =
    'Compare local templates, parts and theme CSS with WordPress, and list the child theme files changed on the server'

  static override enableJsonFlag = true
  static override examples = ['$ lps theme child diff', '$ lps theme child diff --env staging', '$ lps theme child diff --env staging --against production']
  static override flags = {...DiffCommand.againstFlag}

  async run(): Promise<DiffJson> {
    const {flags} = await this.parse(Diff)
    const sides = this.resolveSides(flags.against)
    const targets = ['template', 'part'].map((resource) => this.providerTarget(getResourceStateProvider(resource), sides))
    return this.report([...targets, this.cssTarget(sides), this.childThemeFilesTarget(sides)], sides)
  }
}
