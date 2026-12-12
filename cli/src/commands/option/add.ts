import {Args, Flags} from '@oclif/core'
import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {LoopressCommand} from '../../lib/base.js'
import {isNotFoundError} from '../../lib/wp-client.js'
import {
  defaultReadonlyFor,
  defaultRefsFor,
  isReservedOptionName,
  type LocalOption,
  optionEndpoint,
  optionFileName,
  type RemoteOption,
} from '../../utils/option-format.js'

export default class Add extends LoopressCommand {
  static override args = {
    name: Args.string({description: 'Option name to start tracking (see `lps option list`)', required: true}),
  }

  static override description =
    'Read a WordPress option by name and start tracking it locally. Run `lps option list` first to find the name: ' +
    'this copies a raw value across environments, verify it does not embed post/user IDs before pushing it elsewhere.'

  static override enableJsonFlag = true
  static override examples = ['$ lps option add wpseo_titles', '$ lps option add siteurl']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    path: Flags.string({description: 'Path to options directory (overrides project config)'}),
  }

  async run(): Promise<LocalOption> {
    const {args, flags} = await this.parse(Add)
    const {name} = args
    const dir = this.resolveOptionsPath(flags.path)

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
    const local: LocalOption = {autoload: remote.autoload, name, readonly: defaultReadonlyFor(name), value: remote.value}
    if (refs) local.refs = refs

    if (this.dryRun) {
      this.log(`[dry-run] Would track "${name}" at ${file}`)
      return local
    }

    await mkdir(dir, {recursive: true})
    await writeFile(file, JSON.stringify(local, null, 2) + '\n')

    this.log(`Tracking "${name}"${local.readonly ? ' (readonly: push will skip it, see the file to override)' : ''} at ${file}`)
    return local
  }
}
