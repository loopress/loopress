import {Args, Flags} from '@oclif/core'
import {mkdir, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'

import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {readLastSeen, writeLastSeen} from '../../adapters/state/last-seen.js'
import {readSnapshotWithSite} from '../../adapters/state/site-snapshots.js'
import {recordToState} from '../../adapters/state/snapshot-store.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../../core/base.js'
import {OPTION} from '../../resources/option/descriptor.js'
import {
  defaultReadonlyFor,
  defaultRefsFor,
  isReservedOptionName,
  type LocalOption,
  optionEndpoint,
  optionFileName,
  type RemoteOption,
  toLocalOption,
} from '../../resources/option/format.js'
import {errorMessage} from '../../utils/narrow.js'

type AddResult = LocalOption | {error: string; name: string}

export default class Add extends LoopressCommand {
  static override args = {
    name: Args.string({description: 'Option name to start tracking (see `lps option list`)', required: true}),
  }

  static override description =
    'Read a WordPress option by name and start tracking it locally. Run `lps option list` first to find the name: ' +
    'this copies a raw value across environments, verify it does not embed post/user IDs before pushing it elsewhere.'

  static override enableJsonFlag = true
  static override examples = [
    '$ lps option add wpseo_titles',
    '$ lps option add siteurl blogdescription',
    String.raw`$ lps option list --plugin woocommerce --json | jq -j '.[].name + "\u0000"' | xargs -0 -r lps option add`,
  ]

  static override flags = {
    ...LoopressCommand.dryRunFlag,
    path: Flags.string({description: 'Path to options directory (overrides project config)'}),
  }

  // One entry per name, in order. A refused name is reported and does not stop the others; the
  // exit code is non-zero if any failed. A lone name keeps failing the command with its message.
  static override strict = false

  async run(): Promise<AddResult[]> {
    const {argv, flags} = await this.parse(Add)
    const names = [...new Set(argv.map(String))]
    const dir = resolveResourceDir(OPTION.id, this.localConfig, flags.path)

    const [only] = names
    if (only !== undefined && names.length === 1) return [await this.addOne(only, dir)]

    const results: AddResult[] = []
    for (const name of names) {
      try {
        // eslint-disable-next-line no-await-in-loop -- sequential: one request at a time to the site
        results.push(await this.addOne(name, dir))
      } catch (error) {
        const message = errorMessage(error)
        results.push({error: message, name})
        this.logToStderr(`Could not add "${name}": ${message}`)
      }
    }

    const failed = results.filter((result) => 'error' in result).length
    if (failed > 0) {
      const summary = `${failed} of ${names.length} options could not be added.`
      if (!this.jsonEnabled()) this.error(summary)
      process.exitCode = 1
    }

    return results
  }

  private async addOne(name: string, dir: string): Promise<LocalOption> {

    // The site trims the name it reads: a padded one would be tracked under a name the readonly
    // and page-reference defaults do not recognize.
    if (name !== name.trim()) {
      this.error(`"${name}" starts or ends with a space: pass the option name without it.`)
    }

    if (isReservedOptionName(name)) {
      this.error(`"${name}" is managed by \`lps plugin\`/\`lps theme\`, not \`lps option\`.`)
    }

    // Throws for a reserved Windows name: before any request to the site.
    let file: string
    try {
      file = join(dir, optionFileName(name))
    } catch (error) {
      this.error(error instanceof Error ? error.message : String(error))
    }

    const refs = defaultRefsFor(name)
    let remote: RemoteOption
    try {
      remote = await this.wp.get<RemoteOption>(optionEndpoint(name, refs))
    } catch (error) {
      if (isNotFoundError(error)) {
        this.error(`Option "${name}" was not found on ${this.siteConfig.url}. Run \`lps option list\` to see available names.`)
      }

      throw error
    }

    // The tracked name, never the site's echo of it: an older plugin answers with it percent-encoded.
    const local = {...toLocalOption(remote, defaultReadonlyFor(name), refs), name}

    if (this.dryRun) {
      this.log(`[dry-run] Would track "${name}" at ${file}`)
      return local
    }

    await mkdir(dir, {recursive: true})
    await writeFile(file, JSON.stringify(local, null, 2) + '\n')
    await this.recordAdded(name, remote)

    this.log(`Tracking "${name}"${local.readonly ? ' (readonly: push will skip it, see the file to override)' : ''} at ${file}`)
    return local
  }

  // The value just read joins the baseline of the push's outside-edits guard, so a push of the
  // newly tracked option is not taken for an overwrite of a change made outside Loopress. Added
  // to the baseline that guard would use (the newer of what this machine last saw and the latest
  // snapshot),
  // the other options keep theirs. With no baseline at all, nothing is recorded: the guard then
  // reads the site's push log. Best effort: a failure only warns.
  private async recordAdded(name: string, remote: RemoteOption): Promise<void> {
    const rootDir = resolve(process.cwd(), this.rootDir)
    const environment = this.siteConfig.name
    try {
      const lastSeen = await readLastSeen(rootDir, 'option', environment)
      const snapshot = await readSnapshotWithSite(this.siteSnapshots, rootDir, 'option', environment).catch(() => {/* no snapshot, from this machine or on the site */})
      // The newest observation wins, as in the push guard: a push whose last-seen write failed
      // leaves a snapshot newer than the record.
      let state = lastSeen?.state && !(snapshot && snapshot.createdAt > lastSeen.updatedAt) ? lastSeen.state : undefined
      let keys = state ? lastSeen?.keys : undefined
      if (!state) {
        if (!snapshot) return
        state = recordToState(snapshot.afterState)
        keys = new Set([...(lastSeen?.keys ?? []), ...state.keys()])
      }

      state.set(name, {autoload: remote.autoload, value: remote.value})
      await writeLastSeen(rootDir, 'option', environment, {keys: [...(keys ?? []), name], state})
    } catch (error) {
      this.warn(`Could not record what ${this.siteConfig.url} holds for ${name}: ${errorMessage(error)}`)
    }
  }
}
