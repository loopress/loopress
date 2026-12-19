import {LoopressCommand} from '../../core/base.js'
import {pluralize} from '../../utils/pluralize.js'
import {type NormalizedSnippet, normalizeSnippet, SNIPPETS_ENDPOINT} from '../../resources/snippet/format.js'

export default class List extends LoopressCommand {
  static override description = 'List snippets currently on WordPress'
  static override enableJsonFlag = true
  static override examples = ['$ lps snippet list']

  async run(): Promise<NormalizedSnippet[]> {
    const remoteList = await this.wp.get<Array<Record<string, unknown>>>(SNIPPETS_ENDPOINT)
    const snippets = remoteList.map((r) => normalizeSnippet(r))

    if (snippets.length === 0) {
      this.log('No snippets found')
      return snippets
    }

    this.log(`Found ${pluralize(snippets.length, 'snippet')}:`)
    this.log('')

    for (const snippet of snippets) {
      this.log(`  ${snippet.id}. ${snippet.name}`)
      this.log(`     Active: ${snippet.active ? 'yes' : 'no'}`)
      if (snippet.tags.length > 0) {
        this.log(`     Tags: ${snippet.tags.join(', ')}`)
      }

      if (snippet.description) {
        this.log(`     Description: ${snippet.description}`)
      }

      this.log('')
    }

    return snippets
  }
}
