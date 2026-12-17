import {Args} from '@oclif/core'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import pMap from 'p-map'

import {LoopressCommand} from '../../lib/base.js'
import {loadFiles} from '../../lib/load-files.js'
import {isNotFoundError, SITE_REQUEST_CONCURRENCY, unprocessableReason} from '../../lib/wp-client.js'
import {asRecord, writeJsonFile} from '../../lib/write-json-file.js'
import {defaultRefsFor, type LocalOption, optionEndpoint, optionFileName, parseLocalOption, type RemoteOption, toLocalOption} from '../../utils/option-format.js'
import {pluralize} from '../../utils/pluralize.js'

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to options directory (overrides project config)'}),
  }

  static override description =
    'Refresh locally tracked options from WordPress. Options not yet tracked are never pulled, run `lps option add <name>` for those first.'

  static override enableJsonFlag = true
  static override examples = ['$ lps option pull']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
  }

  async run(): Promise<LocalOption[]> {
    const {args} = await this.parse(Pull)
    const dir = this.resolveOptionsPath(args.path)
    const {url} = this.siteConfig

    this.log(`Pulling tracked options from ${url}`)
    this.log(`Options path: ${dir}`)

    const tracked = await loadFiles<LocalOption>(dir, {
      extension: '.json',
      onSkip: (message) => {
        this.warn(message)
      },
      parse: parseLocalOption,
    })

    if (tracked.length === 0) {
      this.log('Nothing tracked locally. Run `lps option add <name>` first.')
      return []
    }

    await this.guardLocalChanges([dir])

    if (this.dryRun) {
      this.log(`[dry-run] Would refresh ${pluralize(tracked.length, 'option')}: ${tracked.map((option) => option.name).join(', ')}`)
      return tracked
    }

    const refreshed: LocalOption[] = []
    const orphans: string[] = []

    const pulled = await pMap(tracked, async (option) => ({option, result: await this.pullOption(dir, option)}), {concurrency: SITE_REQUEST_CONCURRENCY})
    for (const {option, result} of pulled) {
      if (result === null) {
        orphans.push(optionFileName(option.name))
      } else if (result !== 'skipped') {
        refreshed.push(result)
        this.log(`Pulled: ${option.name}`)
      }
    }

    await this.removeOrphanedFiles(dir, orphans, `in ${dir} no longer present on WordPress`)
    // The baseline of the next push's outside-edits guard: what this pull brought in.
    this.recordPulledKeys('option', refreshed.map((option) => option.name))
    await this.commitLastSeen(dir)

    this.log(`Pulled ${pluralize(refreshed.length, 'option')}`)
    return refreshed
  }

  // Returns the refreshed option (and writes it to disk), or null when the tracked name is a
  // 404 on this environment: absent, not a failure (see the orphan reconciliation in run()).
  // readonly and refs are local declarations with no WordPress counterpart, always preserved
  // from the existing file rather than overwritten by the pulled value. 'skipped' when a page
  // reference can't be resolved (422): never written as a raw ID, and the other options still refresh.
  private async pullOption(dir: string, option: LocalOption): Promise<'skipped' | LocalOption | null> {
    const refs = option.refs ?? defaultRefsFor(option.name)
    let remote: RemoteOption
    try {
      remote = await this.wp.get<RemoteOption>(optionEndpoint(option.name, refs))
    } catch (error) {
      if (isNotFoundError(error)) return null
      const reason = unprocessableReason(error)
      if (reason === undefined) throw error
      this.warn(`${option.name}: ${reason} Not pulled, the local file is left as is.`)
      return 'skipped'
    }

    // The tracked name, never the site's echo of it: an older plugin answers with it percent-encoded.
    const local = {...toLocalOption(remote, option.readonly, refs), name: option.name}
    // A file that already says the same keeps its bytes, `revision` key included. Compared as JSON:
    // a key left undefined (`readonly`) is not in the file.
    await writeJsonFile(join(dir, optionFileName(option.name)), local, (existing) => {
      const rest = Object.fromEntries(Object.entries(asRecord(existing)).filter(([key]) => key !== 'revision'))
      return isDeepStrictEqual(rest, Object.fromEntries(Object.entries(local).filter(([, value]) => value !== undefined)))
    })
    return local
  }
}
