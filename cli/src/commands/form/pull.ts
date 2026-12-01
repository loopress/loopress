import {Args} from '@oclif/core'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {LoopressCommand} from '../../lib/base.js'
import {numericPrefixKey} from '../../lib/find-orphaned-files.js'
import {FORM_ENDPOINT, getFormId, getFormTitle} from '../../utils/form-format.js'
import {pluralize} from '../../utils/pluralize.js'
import {toSlug} from '../../utils/to-slug.js'

type FormPullResult = {orphans: string[]; path: string; skipped: number; status: 'dry-run' | 'success'}

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to forms directory (overrides project config)'}),
  }

  static override description = 'Pull forms from WordPress into local files'
  static override enableJsonFlag = true
  static override examples = ['$ lps form pull']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
  }

  async run(): Promise<FormPullResult> {
    const {args} = await this.parse(Pull)
    const {url} = this.siteConfig
    const path = this.resolveFormPath(args.path)

    this.log(`Pulling forms from ${url}`)
    this.log(`Forms path: ${path}`)

    const remoteList = await this.wp.get<Array<Record<string, unknown>>>(FORM_ENDPOINT)
    const withId = remoteList.flatMap((form) => {
      const id = getFormId(form)
      return id === null ? [] : [{form, id}]
    })
    const skipped = remoteList.length - withId.length

    // Only matches files following the `<id>-<slug>.json` convention pull/push themselves
    // produce, same principle as `snippet pull`.
    const orphans = await this.findPullOrphans('form', path, new Set(withId.map(({id}) => String(id))), {
      extensions: ['.json'],
      key: numericPrefixKey,
    })

    await this.pullDirectory(path, withId, orphans, {
      dryRunMessage: `Would pull ${pluralize(withId.length, 'form')} to ${path}`,
      orphanReason: `in ${path} no longer present on WordPress`,
      pulledMessage: `Pulled ${pluralize(withId.length, 'form')} to ${path}`,
      title: ({form}) => getFormTitle(form),
      async write({form, id}, writeDir) {
        const title = getFormTitle(form)
        // `revision` is server bookkeeping (see RemoteForm in form-format.ts), never part of
        // the tracked configuration: never persisted locally.
        const local = Object.fromEntries(Object.entries(form).filter(([key]) => key !== 'revision'))
        await writeFile(join(writeDir, `${id}-${toSlug(title, 'untitled')}.json`), JSON.stringify(local, null, 2) + '\n')
      },
    })

    if (this.dryRun) return {orphans, path, skipped, status: 'dry-run'}

    if (skipped > 0) {
      this.warn(`${pluralize(skipped, 'form')} skipped because they have no id`)
    }

    return {orphans, path, skipped, status: 'success'}
  }
}
