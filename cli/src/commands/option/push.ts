import {Args} from '@oclif/core'

import type {ResourceState} from '../../core/diff-state.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {type PushChange, PushCommand} from '../../core/push-command.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {OPTION} from '../../resources/option/descriptor.js'
import {type LocalOption, optionEndpoint, parseLocalOption, partitionByReadonly, type RemoteOption, withoutSiteOnlyKeys} from '../../resources/option/format.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

type PushResult = {
  changes?: PushChange[]
  pushed: string[]
  skipped: string[]
  status: 'dry-run' | 'success'
}

export default class Push extends PushCommand {
  static override args = {
    path: Args.string({description: 'Path to options directory (overrides project config)'}),
  }

  static override description =
    'Push tracked options to WordPress (readonly ones skipped)'

  static override enableJsonFlag = true
  static override examples = ['$ lps option push']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
  }

  // The site's options as this push read them, checked (outside edits) and saved for rollback.
  private beforeState: ResourceState | undefined

  // The refs `beforeState` holds each option with: of two files naming one, the last one's.
  private stateRefs = new Map<string, LocalOption['refs']>()

  async run(): Promise<PushResult> {
    const {args} = await this.parse(Push)
    const dir = resolveResourceDir(OPTION.id, this.localConfig, args.path)
    const {url} = this.siteConfig

    this.log(`Pushing tracked options to ${url}`)
    this.log(`Options path: ${dir}`)

    const tracked = await loadFiles<LocalOption>(dir, {
      extension: '.json',
      onSkip: (message) => {
        this.skipFile(message)
      },
      parse: parseLocalOption,
    })

    const {skipped, writable} = partitionByReadonly(tracked)
    this.stateRefs = new Map(tracked.map((option) => [option.name, option.refs]))

    const provider = getResourceStateProvider('option')
    // Readonly options are never written, so a site-side change to one is no reason to stop.
    const writableNames = new Set(writable.map((option) => option.name))
    const beforeState = await this.captureBeforePushState(provider, dir, (name) => writableNames.has(name))
    this.beforeState = beforeState

    if (skipped.length > 0) {
      this.log(`Skipping ${pluralize(skipped.length, 'readonly option')}: ${skipped.map((option) => option.name).join(', ')}`)
    }

    this.log(`Found ${pluralize(writable.length, 'option')} to push`)
    this.warnEnvironmentUrls(writable.map((option) => ({id: `options/${option.name}`, value: option.value})))

    let pushed: string[] = []
    await this.applyPush({beforeState, dir, failed: (count) => `${pluralize(count, 'option')} failed to push.`, leftOutFiles: true, provider}, async () => {
      pushed = await this.writePlanned({
        id: (option) => option.name,
        items: writable,
        label: (option) => option.name,
        plural: 'options',
        write: async (option, task) => this.pushOption(option, task),
      })
    })

    const skippedNames = skipped.map((option) => option.name)

    if (this.dryRun) return {changes: this.previewChanges, pushed, skipped: skippedNames, status: 'dry-run'}

    this.log(this.inSync ? 'All options already up to date.' : 'All options pushed.')
    return {pushed, skipped: skippedNames, status: 'success'}
  }

  private async currentOption(option: LocalOption): Promise<RemoteOption | undefined> {
    const refs = this.stateRefs.has(option.name) ? this.stateRefs.get(option.name) : option.refs
    try {
      // With the same refs as the state provider's read, so the value compares as it did then. Not
      // with --overwrite, which compares nothing: a reference the site can no longer turn into a
      // path (a deleted page) must not stop the write that replaces it.
      return await this.wp.get<RemoteOption>(optionEndpoint(option.name, this.overwrite ? undefined : refs))
    } catch (error) {
      if (isNotFoundError(error)) return undefined
      throw error
    }
  }

  private async pushOption(option: LocalOption, task?: {output: string}): Promise<void> {
    if (this.dryRun) {
      // Not in the preview: the site refused to hand it out, and will refuse the push too.
      if (this.previewStates && !this.previewStates.local.has(option.name)) {
        try {
          await this.currentOption(option)
        } catch (error) {
          this.reportTaskFailure(`Failed to push ${option.name}: ${errorMessage(error)}`, error, task)
        }
      }

      // The preview already printed `unchanged` for this option: one line per option, not two.
      const unchanged = this.previewChanges.some((change) => change.id === option.name && change.status === 'unchanged')
      if (task && !unchanged) task.output = `[dry-run] Would push: ${option.name}`
      return
    }

    try {
      // Read the option's current revision right before writing it, and send it back as
      // `expectedRevision`: WordPress refuses the write (412) if something else changed the
      // option in between, instead of this push silently overwriting it (#234). No revision to
      // condition on for an option that doesn't exist remotely yet (a first push, an upsert
      // create): falls back to today's unconditional write, same as before this existed.
      // That read alone would take in an edit made since this push started (a slow push of many
      // options), so the value is first compared with the state the push checked and saved for
      // rollback: an edit no snapshot holds is never overwritten.
      const current = await this.currentOption(option)
      this.refuseChangedDuringPush({
        beforeState: this.beforeState,
        id: option.name,
        label: `"${option.name}"`,
        now: current === undefined ? undefined : {autoload: current.autoload, value: withoutSiteOnlyKeys(option.name, current.value)},
        resource: 'option',
        revision: current?.revision,
      })
      const expectedRevision = current?.revision
      const body: Record<string, unknown> = {autoload: option.autoload, value: option.value}
      if (option.refs) body.refs = option.refs
      if (expectedRevision !== undefined) body.expectedRevision = expectedRevision

      this.noteWritten(option.name, await this.wp.put(optionEndpoint(option.name), body))
      if (task) task.output = `Pushed: ${option.name}`
    } catch (error) {
      this.reportTaskFailure(`Failed to push ${option.name}: ${errorMessage(error)}`, error, task)
    }
  }
}
