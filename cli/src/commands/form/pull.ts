import {Args} from '@oclif/core'

import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {LoopressCommand} from '../../core/base.js'
import {numericPrefixKey} from '../../core/find-orphaned-files.js'
import {FORM} from '../../resources/form/descriptor.js'
import {FORM_ENDPOINT, getFormId, getFormTitle} from '../../resources/form/format.js'
import {pluralize} from '../../utils/pluralize.js'
import {toSlug} from '../../utils/to-slug.js'

type FormPullResult = {kept: string[]; orphans: string[]; path: string; skipped: number; status: 'dry-run' | 'success'}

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
    const path = resolveResourceDir(FORM.id, this.localConfig, args.path)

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
    const {kept, orphans} = await this.pullDirectory(path, withId, {
      dryRunMessage: `Would pull ${pluralize(withId.length, 'form')} to ${path}`,
      files({form, id}) {
        const title = getFormTitle(form)
        // `revision` is server bookkeeping (see RemoteForm in resources/form/format.ts), never part of
        // the tracked configuration: never persisted locally.
        const local = Object.fromEntries(Object.entries(form).filter(([key]) => key !== 'revision'))
        return [{content: JSON.stringify(local, null, 2) + '\n', path: `${id}-${toSlug(title, 'untitled')}.json`}]
      },
      orphanReason: `in ${path} no longer present on WordPress`,
      orphans: {keep: new Set(withId.map(({id}) => String(id))), matcher: {extensions: ['.json'], key: numericPrefixKey}, resource: 'form'},
      pulledMessage: `Pulled ${pluralize(withId.length, 'form')} to ${path}`,
      title: ({form}) => getFormTitle(form),
    })

    if (this.dryRun) return {kept, orphans, path, skipped, status: 'dry-run'}

    if (skipped > 0) {
      this.warn(`${pluralize(skipped, 'form')} skipped because they have no id`)
    }

    return {kept, orphans, path, skipped, status: 'success'}
  }
}
