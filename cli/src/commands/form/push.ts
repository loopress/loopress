import {Args, Flags} from '@oclif/core'
import {basename, dirname, join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import type {ResourceState} from '../../core/diff-state.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {putOrCreate} from '../../adapters/wordpress/put-or-create.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {ChangedDuringPushError, planRefusals, type PushChange, PushCommand} from '../../core/push-command.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {FORM} from '../../resources/form/descriptor.js'
import {
  FORM_ENDPOINT,
  formatStrippedStrings,
  formEndpoint,
  getFormId,
  getFormTitle,
  type RemoteForm,
  strippedStrings,
} from '../../resources/form/format.js'
import {canonicalRemoteForm} from '../../resources/form/state.js'
import {errorMessage, isRecord} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'
import {renameWithRetry} from '../../utils/rename-retry.js'
import {toSlug} from '../../utils/to-slug.js'
import {writeFileAtomic} from '../../utils/write-file-atomic.js'

type FormFile = {data: Record<string, unknown>; filePath: string}

// Same ids as the form state's (core/resource-state.ts).
const formStateId = ({data, filePath}: FormFile) => String(getFormId(data) ?? `local:${basename(filePath, '.json')}`)

type FormPushResult = {changes?: PushChange[]; path: string; status: 'dry-run' | 'success'}

export default class Push extends PushCommand {
  static override args = {
    path: Args.string({description: 'Path to forms directory (overrides project config)'}),
  }

  static override description =
    'Push forms to WordPress'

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

  // The site's forms as this push read them, checked (outside edits) and saved for rollback.
  private beforeState: ResourceState | undefined

  // No earlier push to this environment: a local id may come from another site.
  private idsUnverified = false
  // The files of this push, so a form created by it can be told apart from a stale id claimed by a later file.
  private pendingFiles: Array<{data: Record<string, unknown>; filePath: string}> = []

  async run(): Promise<FormPushResult> {
    const {args, flags} = await this.parse(Push)
    const {url} = this.siteConfig
    const path = resolveResourceDir(FORM.id, this.localConfig, args.path)
    this.allowNotifications = flags['allow-notifications']

    this.log(`Pushing forms to ${url}`)
    this.log(`Forms path: ${path}`)

    const provider = getResourceStateProvider('form')
    const beforeState = await this.captureBeforePushState(provider, path)
    this.beforeState = beforeState

    this.idsUnverified = await this.idsFromElsewhere('form')
    const files = await this.loadFiles(path)
    this.refuseDuplicateIds(files)
    this.pendingFiles = files
    this.log(`Found ${pluralize(files.length, 'form')} to push`)

    const refused = planRefusals(files, formStateId, (file) => this.refusal(file, beforeState), this.overwrite)
    // A form the site would strip is refused even when the site holds the stripped copy, and
    // listed first.
    const stripping = new Set(files.filter(({data}) => !this.overwrite && strippedStrings(data, this.allowNotifications).length > 0))
    await this.applyPush({beforeState, dir: path, failed: (count) => `${pluralize(count, 'form')} failed to push.`, leftOutFiles: true, provider}, async () => {
      await this.writePlanned({
        id: formStateId,
        items: [...files.filter((file) => stripping.has(file)), ...files.filter((file) => !stripping.has(file))],
        label: ({data}) => getFormTitle(data),
        plural: 'forms',
        refused,
        write: async ({data, filePath}, task) => this.pushForm(filePath, data, task),
      })
    })

    if (this.dryRun) return {changes: this.previewChanges, path, status: 'dry-run'}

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

  // A corrupted or hand-broken JSON file only skips that form (see adapters/files/load-files.ts).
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
      if (this.dryRun) {
        this.wouldPush(title, task)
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
      // The form read for the write is the one overwritten: an id whose form is titled differently
      // (created since planning, or from another site) is refused unless --overwrite.
      if (current !== undefined && this.idsUnverified && !this.overwrite && getFormTitle(current) !== title) {
        throw new Error(`form ${id} on this site is "${getFormTitle(current)}", not "${title}": the id may come from another site. Pass --overwrite to replace it anyway.`)
      }

      // That read alone would take in an edit made since this push started (one form after the
      // other), so the form is first compared with the state the push checked and saved for
      // rollback: an edit no snapshot holds is never overwritten.
      this.refuseChangedDuringPush(id, current)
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
      if (created && canonicalId !== null) await writeFileAtomic(filePath, JSON.stringify({...data, id: canonicalId}, null, 2) + '\n')
      if (canonicalId !== null) await this.ensureCanonicalFilename(filePath, canonicalId, title)

      if (task) task.output = `Pushed: ${title}`
    } catch (error) {
      this.reportTaskFailure(`Failed to push ${title}: ${errorMessage(error)}`, error, task)
    }
  }

  // Why this push must not write a form without --overwrite: the site strips active content from
  // every string it stores, never silently (rule 6); and with no earlier push to this
  // environment, an id whose form on the site has another title may come from another site.
  // `remote`: the site's forms read before this push, none on a dry run (only stripping is checked).
  private refusal({data, filePath}: FormFile, remote: ResourceState | undefined): string | undefined {
    const title = getFormTitle(data)
    const stripped = strippedStrings(data, this.allowNotifications)
    if (stripped.length > 0) return `${formatStrippedStrings(title, stripped)}\nRemove it from the file, or pass --overwrite to push without it.`

    const id = getFormId(data)
    const current = id === null ? undefined : remote?.get(String(id))
    if (id === null || !isRecord(current) || !this.idsUnverified || getFormTitle(current) === title) return undefined
    return (
      `${basename(filePath)} has id ${id}, but form ${id} on this site is "${getFormTitle(current)}", not "${title}": the id may come from another site. ` +
      'Pass --overwrite to replace it anyway.'
    )
  }

  // Refuses to write a form that changed on the site since this push read it, before any write:
  // what the site holds now is in no rollback snapshot, so overwriting it would lose it.
  // `--overwrite` skips it, like the outside-change check it extends.
  // A form absent now is created again by the write, nothing on the site is lost.
  private refuseChangedDuringPush(id: null | number, current: RemoteForm | undefined): void {
    if (id === null || current === undefined || this.overwrite || this.beforeState === undefined) return
    const before = this.beforeState.get(String(id))
    // A form the list read did not return (one WPForms leaves out of its list, a draft for
    // example) has nothing to compare with: the revision precondition alone guards that write.
    if (!isRecord(before) || isDeepStrictEqual(canonicalRemoteForm(current), canonicalRemoteForm(before))) return
    throw new ChangedDuringPushError(`form ${id} changed on ${this.siteConfig.url} while this push ran, so it was not written. Review with \`lps diff --only form\`, then push again.`)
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

  private releaseClaimsOn(id: number, createdFrom: string): void {
    for (const file of this.pendingFiles) {
      if (file.filePath !== createdFrom && getFormId(file.data) === id) delete file.data.id
    }
  }
}
