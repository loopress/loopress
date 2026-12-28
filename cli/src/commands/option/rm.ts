import {Args, Flags} from '@oclif/core'
import {rm} from 'node:fs/promises'
import {join} from 'node:path'

import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../../core/base.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {OPTION} from '../../resources/option/descriptor.js'
import {optionEndpoint, optionFileName, type RemoteOption} from '../../resources/option/format.js'
import {errorMessage} from '../../utils/narrow.js'

type RemoveResult = {
  deletedRemote: boolean
  // Dry run only: whether the real run also deletes the option on WordPress (not with --local-only).
  deletesRemote?: boolean
  name: string
  status: 'aborted' | 'dry-run' | 'success'
}

export default class Remove extends LoopressCommand {
  static override aliases = ['option:remove']
  static override args = {
    name: Args.string({description: 'Option name to stop tracking', required: true}),
  }

  static override description =
    'Stop tracking an option and delete it from WordPress (--local-only keeps it)'

  static override enableJsonFlag = true
  static override examples = ['$ lps option rm wpseo_titles', '$ lps option rm wpseo_titles --local-only']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.yesFlag,
    'local-only': Flags.boolean({description: 'Untrack locally without deleting the option on WordPress'}),
    path: Flags.string({description: 'Path to options directory (overrides project config)'}),
  }

  async run(): Promise<RemoveResult> {
    const {args, flags} = await this.parse(Remove)
    const {name} = args
    const dir = resolveResourceDir(OPTION.id, this.localConfig, flags.path)
    const {url} = this.siteConfig
    const file = join(dir, optionFileName(name))
    const localOnly = flags['local-only']

    if (localOnly && !this.dryRun) {
      await rm(file, {force: true})
      this.log(`Untracked "${name}" locally (left untouched on ${url})`)
      return {deletedRemote: false, name, status: 'success'}
    }

    const provider = getResourceStateProvider('option')
    // The tracked options, plus this one when it is not tracked: an option with no file in the
    // repo is the one a deletion loses for good.
    const read = async () => {
      const state = await provider.remote(this.wp, (message) => { this.warn(message) }, dir)
      if (!state.has(name)) {
        try {
          const option = await this.wp.get<RemoteOption>(optionEndpoint(name))
          state.set(name, {autoload: option.autoload, value: option.value})
        } catch (error) {
          if (!isNotFoundError(error)) throw error
        }
      }

      return state
    }

    const andDelete = localOnly ? '' : ` and delete it from ${url}`
    const {removed: deletedRemote, status} = await this.applyRm({
      dryRun: `[dry-run] Would untrack "${name}" locally${andDelete}`,
      absentIsFine: true,
      id: name,
      question: `Delete option "${name}" from ${url}? (local tracking also stops)`,
      read,
      // Outside a TTY, an option is removed with no prompt.
      refusal: undefined,
      // Read before the deletion, which removes the file.
      payload: async () => provider.snapshotPayload?.(dir),
      provider,
      remove: async () => {
        try {
          await this.wp.delete(optionEndpoint(name))
        } catch (error) {
          if (!isNotFoundError(error)) throw error
          await this.untrack(file)
          return false
        }

        await this.untrack(file)
        return true
      },
      removed: `Removed "${name}" from ${url} and untracked it locally`,
    })

    if (status === 'dry-run') return {deletedRemote, deletesRemote: !localOnly, name, status}
    if (status !== 'success') return {deletedRemote, name, status}
    if (!deletedRemote) this.log(`"${name}" was already absent on ${url}; untracked it locally`)
    return {deletedRemote, name, status: 'success'}
  }

  // The deletion on the site is done by now: a local file that cannot be removed only warns.
  private async untrack(file: string): Promise<void> {
    await rm(file, {force: true}).catch((error: unknown) => {
      this.warn(`Could not remove ${file}: ${errorMessage(error)}`)
    })
  }
}
