import {Args} from '@oclif/core'

import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../../core/base.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {SNIPPETS_ENDPOINT} from '../../resources/snippet/format.js'

type RmResult = {id: number; removed: boolean; status: 'aborted' | 'dry-run' | 'success'}

export default class Rm extends LoopressCommand {
  static override aliases = ['snippet:remove']
  static override args = {
    id: Args.integer({description: 'The id of the snippet to remove (see `lps snippet list`)', required: true, min: 1}),
  }

  static override description =
    'Remove a snippet from WordPress (local files kept)'

  static override enableJsonFlag = true
  static override examples = ['$ lps snippet rm 12', '$ lps snippet remove 12 --yes']
  static override flags = {...LoopressCommand.dryRunFlag, ...LoopressCommand.yesFlag}

  async run(): Promise<RmResult> {
    const {args} = await this.parse(Rm)
    const {id} = args
    const {url} = this.siteConfig

    const {status} = await this.applyRm({
      dryRun: `[dry-run] Would remove snippet ${id} from ${url}`,
      // Neither the state nor the site's list holds every snippet `rm` removes (a skipped one, a
      // trashed one): ask for this id.
      exists: async () => this.hasSnippet(id),
      id: String(id),
      provider: getResourceStateProvider('snippet'),
      question: `Remove snippet ${id} from ${url}?`,
      refusal: `Removing snippet ${id} needs confirmation. Re-run with --yes.`,
      removed: `Removed snippet ${id} from ${url}`,
      remove: async () => {
        try {
          await this.wp.delete(`${SNIPPETS_ENDPOINT}/${id}`)
        } catch (error) {
          if (isNotFoundError(error)) this.error(`Snippet ${id} is not on ${url}.`)
          throw error
        }

        return true
      },
    })

    return {id, removed: status === 'success', status}
  }

  private async hasSnippet(id: number): Promise<boolean> {
    try {
      await this.wp.get(`${SNIPPETS_ENDPOINT}/${id}`)
      return true
    } catch (error) {
      if (isNotFoundError(error)) return false
      throw error
    }
  }
}
