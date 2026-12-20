import {DiffCommand, type DiffJson} from '../../../core/diff-command.js'
import {getResourceStateProvider} from '../../../core/resource-state.js'

export default class Diff extends DiffCommand {
  static override description =
    'Compare local templates and parts with WordPress'

  static override enableJsonFlag = true
  static override examples = ['$ lps theme child diff', '$ lps theme child diff --env staging', '$ lps theme child diff --env staging --against production']
  static override flags = {...DiffCommand.againstFlag}

  async run(): Promise<DiffJson> {
    const {flags} = await this.parse(Diff)
    const sides = this.resolveSides(flags.against)
    return this.report(
      ['template', 'part'].map((resource) => this.providerTarget(getResourceStateProvider(resource), sides)),
      sides,
    )
  }
}
