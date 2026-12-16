import {Args, Flags} from '@oclif/core'
import {writeFile} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'

import {loadFiles} from '../../lib/load-files.js'
import {errorMessage, isRecord} from '../../lib/narrow.js'
import {type PushChange, PushCommand} from '../../lib/push-command.js'
import {putOrCreate} from '../../lib/put-or-create.js'
import {getResourceStateProvider} from '../../lib/resource-state.js'
import {isNotFoundError} from '../../lib/wp-client.js'
import {
  FORM_ENDPOINT,
  formatStrippedStrings,
  formEndpoint,
  getFormId,
  getFormTitle,
  type RemoteForm,
  strippedStrings,
} from '../../utils/form-format.js'
import {pluralize} from '../../utils/pluralize.js'
import {renameWithRetry} from '../../utils/rename-retry.js'
import {toSlug} from '../../utils/to-slug.js'

type FormPushResult = {changes?: PushChange[]; path: string; status: 'dry-run' | 'success'}

export default class Push extends PushCommand {
  static override args = {
    path: Args.string({description: 'Path to forms directory (overrides project config)'}),
  }

  static override description =
    'Push local form files to WordPress. Local files created or updated remotely are renamed on disk to the `<id>-<slug>.json` convention.'

  static override enableJsonFlag = true
  static override examples = ['$ lps form push', '$ lps form push --allow-notifications']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
    'allow-notifications': Flags.boolean({
      default: false,
      description:
        "Also push each form's notification and confirmation settings (recipients, sender, messages). Off by default: the server keeps its own so a stray push can't redirect submissions.",
    }),
  }

  private allowNotifications = false

  // No earlier push to this environment: a local id may come from another site.
  private idsUnverified = false

  // The files of this push, so a form created by it can be told apart from a stale id claimed by a later file.
  private pendingFiles: Array<{data: Record<string, unknown>; filePath: string}> = []

  async run(): Promise<FormPushResult> {
    const {args, flags} = await this.parse(Push)
    const {url} = this.siteConfig
    const path = this.resolveFormPath(args.path)
    this.allowNotifications = flags['allow-notifications']

    this.log(`Pushing forms to ${url}`)
    this.log(`Forms path: ${path}`)

    const provider = getResourceStateProvider('form')
    const beforeState = await this.captureBeforePushState(provider, path)

    this.idsUnverified = await this.idsFromElsewhere('form')
    const files = await this.loadFiles(path)
    this.refuseDuplicateIds(files)
    this.pendingFiles = files
    this.log(`Found ${pluralize(files.length, 'form')} to push`)

    // A form whose content the site would strip is refused even when the site holds the stripped
    // copy, so it never goes through the unchanged filter.
    const refused = new Set(files.filter(({data}) => !this.overwrite && strippedStrings(data, this.allowNotifications).length > 0))
    await this.runPushTasks(
      // Same ids as the form state's (lib/resource-state.ts).
      [...refused, ...this.skipUnchanged(files.filter((file) => !refused.has(file)), ({data, filePath}) => String(getFormId(data) ?? `local:${basename(filePath, '.json')}`), 'forms')],
      ({data}) => getFormTitle(data),
      async ({data, filePath}, task) => this.pushForm(filePath, data, task),
    )

    await this.writeAfterPushSnapshot(provider, path, beforeState)

    if (this.failedCount > 0) {
      this.error(`${pluralize(this.failedCount, 'form')} failed to push.`)
    }

    this.failOnLeftOutFiles()

    if (this.dryRun) return {changes: this.previewChanges, path, status: 'dry-run'}

    await this.recordSuccess()
    this.log(this.inSync ? 'All forms already up to date.' : 'All forms pushed.')
    return {path, status: 'success'}
  }

  private async currentForm(id: number): Promise<RemoteForm | undefined> {
    try {
      return await this.wp.get<RemoteForm>(formEndpoint(id))
    } catch (error) {
      if (isNotFoundError(error)) return undefined
      throw error
    }
  }

  // Renames the local file to the `<id>-<slug>.json` convention used by `form pull`
  // whenever it doesn't already match (a hand-created file with no id, or a stale slug after
  // a title change in the WordPress admin), same principle as ensureCanonicalFilename in
  // commands/snippet/push.ts.
  private async ensureCanonicalFilename(filePath: string, id: number, title: string): Promise<void> {
    const canonicalPath = join(dirname(filePath), `${id}-${toSlug(title, 'untitled')}.json`)
    if (filePath !== canonicalPath) await renameWithRetry(filePath, canonicalPath)
  }

  // A corrupted or hand-broken JSON file only skips that form (see lib/load-files.ts).
  private async loadFiles(dir: string): Promise<Array<{data: Record<string, unknown>; filePath: string}>> {
    return loadFiles(dir, {
      extension: '.json',
      onSkip: (message) => { this.skipFile(message); },
      parse(raw, filePath) {
        const data: unknown = JSON.parse(raw)
        if (!isRecord(data)) throw new Error('not a JSON object')
        return {data, filePath}
      },
    })
  }

  private async pushForm(filePath: string, data: Record<string, unknown>, task?: {output: string}): Promise<void> {
    const title = getFormTitle(data)

    try {
      this.refuseSilentStripping(data, title)

      if (this.dryRun) {
        if (task) task.output = `[dry-run] Would push: ${title}`
        return
      }

      const id = getFormId(data)
      const payload = {
        ...data,
        ...(this.allowNotifications && {allowNotifications: true}),
        // Tells the plugin its stripping was shown and accepted; without it, the plugin refuses.
        ...(this.overwrite && {allowStripping: true}),
      }

      // Read the form's current revision right before writing it, and send it back as
      // `expectedRevision`: WordPress refuses the write (412) if something else changed the
      // form in between, instead of this push silently overwriting it (#234). No revision to
      // condition on for a form that doesn't exist remotely yet (a first push, or one whose id
      // 404s below and falls back to create): that PUT attempt just 404s too, same as before
      // this existed. Kept out of the POST fallback body (`postPayload`): it is a precondition
      // on an existing resource, meaningless (and never persisted) on a freshly created one.
      const current = id === null ? undefined : await this.currentForm(id)
      this.refuseForeignId(filePath, id, current, title)

      const expectedRevision = current?.revision
      const putPayload = expectedRevision === undefined ? payload : {...payload, expectedRevision}

      const {body, created} = await putOrCreate(this.wp, {
        id,
        payload: putPayload,
        postEndpoint: FORM_ENDPOINT,
        postPayload: payload,
        putEndpoint: formEndpoint,
      })

      const canonicalId = created ? getFormId(body) : id
      // A form this push just created is never the target of another file: a later file that
      // claims its id holds a stale one (the id did not exist before this push), so it is created too.
      if (created && canonicalId !== null) this.releaseClaimsOn(canonicalId, filePath)
      // The id is read from the file, not its name: without it the next push creates the form again.
      if (created && canonicalId !== null) await writeFile(filePath, JSON.stringify({...data, id: canonicalId}, null, 2) + '\n')
      if (canonicalId !== null) await this.ensureCanonicalFilename(filePath, canonicalId, title)

      if (task) task.output = `Pushed: ${title}`
    } catch (error) {
      this.reportTaskFailure(`Failed to push ${title}: ${errorMessage(error)}`, error, task)
    }
  }

  private refuseDuplicateIds(files: Array<{data: Record<string, unknown>; filePath: string}>): void {
    const seen = new Map<number, string>()
    for (const {data, filePath} of files) {
      const id = getFormId(data)
      if (id === null) continue
      const other = seen.get(id)
      if (other !== undefined) {
        this.error(`${basename(other)} and ${basename(filePath)} have the same id ${id}: nothing was pushed. Remove the id from one of them.`)
      }

      seen.set(id, filePath)
    }
  }

  private refuseForeignId(filePath: string, id: null | number, current: RemoteForm | undefined, title: string): void {
    if (id === null || current === undefined || !this.idsUnverified || getFormTitle(current) === title) return
    throw new Error(
      `${basename(filePath)} has id ${id}, but form ${id} on this site is "${getFormTitle(current)}", not "${title}": the id may come from another site. ` +
        'Pass --overwrite to replace it anyway.',
    )
  }

  // The site strips active content from every string it stores: never silently (rule 6).
  private refuseSilentStripping(data: Record<string, unknown>, title: string): void {
    const stripped = strippedStrings(data, this.allowNotifications)
    if (stripped.length > 0 && !this.overwrite) {
      throw new Error(`${formatStrippedStrings(title, stripped)}\nRemove it from the file, or pass --overwrite to push without it.`)
    }
  }

  private releaseClaimsOn(id: number, createdFrom: string): void {
    for (const file of this.pendingFiles) {
      if (file.filePath !== createdFrom && getFormId(file.data) === id) delete file.data.id
    }
  }
}
