import {Args} from '@oclif/core'

import {LoopressCommand} from '../../core/base.js'
import {appProvider, removedAppPayload} from '../../resources/app/snapshot.js'

type RemoveResult = {
  deleted: boolean
  name: string
  status: 'aborted' | 'dry-run' | 'success'
}

export default class Remove extends LoopressCommand {
  static override aliases = ['app:remove']
  static override args = {
    name: Args.string({description: 'App to remove from WordPress', required: true}),
  }

  static override description =
    'Remove a single-page app from WordPress: deletes its bundle from wp-content/loopress/apps/ and unregisters the shortcode. Local files are left untouched.'

  static override enableJsonFlag = true
  static override examples = ['$ lps app rm search']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.yesFlag,
  }

  async run(): Promise<RemoveResult> {
    const {args} = await this.parse(Remove)
    const {name} = args
    const {url} = this.siteConfig

    const {status} = await this.applyRm({
      dryRun: `[dry-run] Would delete app "${name}" from ${url}`,
      payload: async (before) => {
        const {overCap, payload} = await removedAppPayload(this.wp, name, before.get(name))
        if (overCap) this.warn(`\`lps app rollback\` cannot put back "${name}": ${overCap}.`)
        return payload
      },
      provider: appProvider,
      question: `Delete app "${name}" from ${url}?`,
      // Outside a TTY, an app is removed with no prompt.
      refusal: undefined,
      remove: async () => {
        await this.wp.delete(`loopress/v1/apps/${name}`)
        return true
      },
      removed: `Removed app "${name}" from ${url}`,
    })

    return {deleted: status === 'success', name, status}
  }
}
