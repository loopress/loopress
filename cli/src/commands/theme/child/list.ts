import {LoopressCommand} from '../../../core/base.js'
import {CHILD_THEME_ENDPOINT, type ChildTheme} from '../../../resources/child-theme/format.js'
import {pluralize} from '../../../utils/pluralize.js'

type ListResult = Omit<ChildTheme, 'parts' | 'templates'> & {parts: string[]; templates: string[]}

export default class List extends LoopressCommand {
  static override description = 'Show the Loopress child theme of the active block theme: whether it is active, its templates and parts, and those edited in the Site Editor'
  static override enableJsonFlag = true
  static override examples = ['$ lps theme child list']

  async run(): Promise<ListResult> {
    const child = await this.wp.get<ChildTheme>(CHILD_THEME_ENDPOINT)
    // The markup is only needed by `template diff`, it would drown the JSON output here.
    const result = {...child, parts: child.parts.map((part) => part.slug), templates: child.templates.map((template) => template.slug)}

    if (!child.exists) {
      this.log(`No Loopress child theme yet (${child.stylesheet}), run lps theme child push.`)
      return result
    }

    this.log(`${child.stylesheet} (child of ${child.parent}, ${child.active ? 'active' : 'not active'})`)
    this.log(`  ${pluralize(result.templates.length, 'template')}: ${result.templates.join(', ') || 'none'}`)
    this.log(`  ${pluralize(result.parts.length, 'part')}: ${result.parts.join(', ') || 'none'}`)
    if (child.customized.length > 0) this.log(`  Edited in the Site Editor: ${child.customized.join(', ')}`)

    return result
  }
}
