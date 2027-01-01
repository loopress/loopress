import {Args} from '@oclif/core'

import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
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
    'Remove a single-page app from WordPress (local files kept)'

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
      // The state leaves out an app whose upload never finished, and the list one whose directory is
      // gone but whose record is left: `rm` removes both.
      exists: async () => (await this.wp.get<Array<{name: string}>>('loopress/v1/apps')).some((app) => app.name === name) || this.hasRecord(name),
      id: name,
      payload: async (before) => {
        const {overCap, payload} = await removedAppPayload(this.wp, name, before.get(name))
        if (overCap) this.warn(`\`lps app rollback\` cannot put back "${name}": ${overCap}.`)
        return payload
      },
      provider: appProvider,
      // No item asked for: the committed builds alone, without the broken mark `lps diff` needs. The
      // snapshot is what a rollback compares the site with.
      read: async () => appProvider.remote(this.wp, () => {/* never warns */}, '', []),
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

  private async hasRecord(name: string): Promise<boolean> {
    try {
      await this.wp.get(`loopress/v1/apps/${name}/manifest`)
      return true
    } catch (error) {
      if (isNotFoundError(error)) return false
      throw error
    }
  }
}
