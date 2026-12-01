import {confirm} from '@inquirer/prompts'
import {Args} from '@oclif/core'

import {appProvider, removedAppPayload} from '../../lib/app-snapshot.js'
import {LoopressCommand} from '../../lib/base.js'
import {guardProductionPush} from '../../lib/guard-production-push.js'
import {isInteractive} from '../../lib/interactive.js'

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

    if (this.dryRun) {
      this.log(`[dry-run] Would delete app "${name}" from ${url}`)
      return {deleted: false, name, status: 'dry-run'}
    }

    await guardProductionPush({
      dryRun: this.dryRun,
      error: (message) => this.error(message),
      siteConfig: this.siteConfig,
      verb: 'Remove from',
      yes: this.yes,
    })

    if (!this.yes && isInteractive()) {
      const isProceed = await confirm({default: false, message: `Delete app "${name}" from ${url}?`})
      if (!isProceed) {
        this.log('Aborted.')
        return {deleted: false, name, status: 'aborted'}
      }
    }

    await this.removeWithSnapshot({
      payload: async (before) => {
        const {overCap, payload} = await removedAppPayload(this.wp, name, before.get(name))
        if (overCap) this.warn(`\`lps app rollback\` cannot put back "${name}": ${overCap}.`)
        return payload
      },
      provider: appProvider,
      remove: async () => {
        await this.wp.delete(`loopress/v1/apps/${name}`)
        return true
      },
      removed: `Removed app "${name}" from ${url}`,
    })

    return {deleted: true, name, status: 'success'}
  }
}
