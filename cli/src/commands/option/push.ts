import {Args} from '@oclif/core'

import {loadFiles} from '../../adapters/files/load-files.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {type PushChange, PushCommand} from '../../core/push-command.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {OPTION} from '../../resources/option/descriptor.js'
import {type LocalOption, optionEndpoint, parseLocalOption, partitionByReadonly, type RemoteOption} from '../../resources/option/format.js'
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
    'Push locally tracked, non-readonly options to WordPress (upsert only, never deletes an untracked option). ' +
    'Options marked "readonly": true in their local file are skipped, edit the file to override.'

  static override enableJsonFlag = true
  static override examples = ['$ lps option push']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
  }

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

    const provider = getResourceStateProvider('option')
    // Readonly options are never written, so a site-side change to one is no reason to stop.
    const writableNames = new Set(writable.map((option) => option.name))
    const beforeState = await this.captureBeforePushState(provider, dir, (name) => writableNames.has(name))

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

  private async currentRevision(name: string): Promise<string | undefined> {
    try {
      const current = await this.wp.get<RemoteOption>(optionEndpoint(name))
      return current.revision
    } catch (error) {
      if (isNotFoundError(error)) return undefined
      throw error
    }
  }

  private async pushOption(option: LocalOption, task?: {output: string}): Promise<void> {
    if (this.dryRun) {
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
      const expectedRevision = await this.currentRevision(option.name)
      const body: Record<string, unknown> = {autoload: option.autoload, value: option.value}
      if (option.refs) body.refs = option.refs
      if (expectedRevision !== undefined) body.expectedRevision = expectedRevision

      await this.wp.put(optionEndpoint(option.name), body)
      if (task) task.output = `Pushed: ${option.name}`
    } catch (error) {
      this.reportTaskFailure(`Failed to push ${option.name}: ${errorMessage(error)}`, error, task)
    }
  }
}
