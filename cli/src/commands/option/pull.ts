import {Args} from '@oclif/core'
import {Buffer} from 'node:buffer'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import pMap from 'p-map'

import type {PlannedFile} from '../../core/pull-plan.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {asRecord, jsonFileContent} from '../../adapters/files/write-json-file.js'
import {isNotFoundError, protectedReason, SITE_REQUEST_CONCURRENCY, unprocessableReason} from '../../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../../core/base.js'
import {OPTION} from '../../resources/option/descriptor.js'
import {defaultRefsFor, type LocalOption, optionEndpoint, optionFileName, parseLocalOption, protectedOptionWarning, type RemoteOption, toLocalOption} from '../../resources/option/format.js'
import {isSameAutoload, matchEmptySidebars} from '../../resources/option/state.js'
import {pluralize} from '../../utils/pluralize.js'

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to options directory (overrides project config)'}),
  }

  static override description =
    'Refresh tracked options from WordPress'

  static override enableJsonFlag = true
  static override examples = ['$ lps option pull']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
  }

  async run(): Promise<LocalOption[]> {
    const {args} = await this.parse(Pull)
    const dir = resolveResourceDir(OPTION.id, this.localConfig, args.path)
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

    if (this.dryRun) {
      await this.pullFiles(dir, {files: undefined})
      this.log(`[dry-run] Would refresh ${pluralize(tracked.length, 'option')}: ${tracked.map((option) => option.name).join(', ')}`)
      return tracked
    }

    // Every site read first, then one plan: a refused pull writes nothing.
    const pulled = await pMap(tracked, async (option) => ({option, result: await this.pullOption(dir, option)}), {concurrency: SITE_REQUEST_CONCURRENCY})
    const refreshed = pulled.flatMap(({result}) => (result === null || result === 'skipped' ? [] : [result.local]))
    // An option skipped (422) is still on the site: never an orphan.
    const onSite = new Set(pulled.filter(({result}) => result !== null).map(({option}) => option.name))
    const plan = await this.pullFiles(dir, {
      files: pulled.flatMap(({result}) => (result === null || result === 'skipped' ? [] : [result.file])),
      orphans: {keep: onSite, keyed: tracked.map((option) => ({file: optionFileName(option.name), key: option.name})), resource: 'option'},
    })
    for (const option of refreshed) this.log(`Pulled: ${option.name}`)

    const removed = await this.removeOrphanedFiles(dir, plan.orphans, `in ${dir} no longer present on WordPress`)
    // The baseline of the next push's outside-edits guard: what this pull brought in. The keys it
    // did not write stay recorded so a later pull still finds their orphans: the skipped options,
    // the kept orphans, and the orphans whose removal was declined.
    const refreshedNames = refreshed.map((option) => option.name)
    this.recordPulledKeys('option', refreshedNames, [...plan.seenKeys, ...(removed ? [] : plan.orphanKeys)])
    // The file may keep `auto`: the baseline holds the site's choice, or the next push reads it as an outside edit.
    for (const {result} of pulled) {
      if (result !== null && result !== 'skipped') this.recordReadState('option', result.local.name, {autoload: result.siteAutoload})
    }

    await this.commitLastSeen(dir)

    this.log(`Pulled ${pluralize(refreshed.length, 'option')}`)
    return refreshed
  }

  // Returns the refreshed option and the file it becomes, or null when the tracked name is a 404
  // on this environment: absent, an orphan if the site had it at the last pull (see run()).
  // readonly and refs are local declarations with no WordPress counterpart, always preserved
  // from the existing file rather than overwritten by the pulled value. 'skipped' when a page
  // reference can't be resolved (422): never written as a raw ID, and the other options still refresh.
  private async pullOption(dir: string, option: LocalOption): Promise<'skipped' | null | {file: PlannedFile; local: LocalOption; siteAutoload: string}> {
    const refs = option.refs ?? defaultRefsFor(option.name)
    let remote: RemoteOption
    try {
      remote = await this.wp.get<RemoteOption>(optionEndpoint(option.name, refs))
    } catch (error) {
      if (isNotFoundError(error)) return null
      const refusal = protectedReason(error)
      if (refusal !== undefined) {
        this.warn(protectedOptionWarning(option.name, refusal, dir))
        return 'skipped'
      }

      const reason = unprocessableReason(error)
      if (reason === undefined) throw error
      this.warn(`${option.name}: ${reason} Not pulled, the local file is left as is.`)
      return 'skipped'
    }

    // The tracked name, never the site's echo of it: an older plugin answers with it percent-encoded.
    // `auto` in the file leaves the autoload to WordPress: its choice is no change, as in `lps diff`.
    const autoload = isSameAutoload(option.autoload, remote.autoload) ? option.autoload : remote.autoload
    const local = {...toLocalOption(matchEmptySidebars(option.name, remote, option), option.readonly, refs), autoload, name: option.name}
    // A file that already says the same keeps its bytes, `revision` key included. Compared as JSON:
    // a key left undefined (`readonly`) is not in the file.
    const path = optionFileName(option.name)
    const content = await jsonFileContent(join(dir, path), local, (existing) => {
      const rest = Object.fromEntries(Object.entries(asRecord(existing)).filter(([key]) => key !== 'revision'))
      return isDeepStrictEqual(rest, Object.fromEntries(Object.entries(local).filter(([, value]) => value !== undefined)))
    })
    return {file: {content: typeof content === 'string' ? Buffer.from(content) : content, path}, local, siteAutoload: remote.autoload}
  }
}
