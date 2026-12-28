import {Args, Flags} from '@oclif/core'
import {join} from 'node:path'
import pMap from 'p-map'

import type {ResourceState} from '../../core/diff-state.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {type PushChange, PushCommand} from '../../core/push-command.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {ACF} from '../../resources/acf/descriptor.js'
import {ACF_OBJECT_TYPES, acfEndpoint, acfFieldChanges, acfObjectEndpoint, type AcfObjectType, getAcfKey} from '../../resources/acf/format.js'
import {canonicalAcf} from '../../resources/acf/state.js'
import {errorMessage, isRecord} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

// A changed field group also names its fields that the push adds, removes or changes.
type AcfChange = PushChange & {fields?: ReturnType<typeof acfFieldChanges>}

type AcfPushResult = {changes?: AcfChange[]; path: string; status: 'dry-run' | 'success'; types: AcfObjectType[]}

export default class Push extends PushCommand {
  static override aliases = ['scf:push']
  static override args = {
    path: Args.string({description: 'Path to ACF directory (overrides project config)'}),
  }

  static override description = 'Push ACF field groups, post types, taxonomies and options pages to WordPress'
  static override enableJsonFlag = true
  static override examples = ['$ lps acf push', '$ lps acf push --type field-groups']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
    type: Flags.option({description: 'Limit to specific ACF object types', multiple: true, options: ACF_OBJECT_TYPES})(),
  }

  // The site's ACF objects as this push read them, checked (outside edits) and saved for rollback.
  private beforeState: ResourceState | undefined

  async run(): Promise<AcfPushResult> {
    const {args, flags} = await this.parse(Push)
    const {url} = this.siteConfig
    const path = resolveResourceDir(ACF.id, this.localConfig, args.path)
    const types = flags.type && flags.type.length > 0 ? flags.type : [...ACF_OBJECT_TYPES]

    this.log(`Pushing ACF configuration to ${url}`)
    this.log(`ACF path: ${path}`)

    const provider = getResourceStateProvider('acf')
    // `--type` leaves the other types untouched: only the pushed ones count as overwritten.
    const beforeState = await this.captureBeforePushState(provider, path, (id) => types.some((type) => id.startsWith(`${type}/`)))
    this.beforeState = beforeState

    const leftOnSite = {covers: (id: string) => types.some((type) => id.startsWith(`${type}/`)), noun: 'ACF object', plural: 'ACF objects'}
    await this.applyPush({beforeState, dir: path, failed: (count) => `${pluralize(count, 'ACF object')} failed to push.`, leftOnSite, leftOutFiles: true, provider}, async () => {
      await pMap(types, (type) => this.pushType(type, path), {concurrency: 1})
    })

    if (this.dryRun) {
      const states = this.previewStates
      const changes = this.previewChanges.map((change): AcfChange => {
        if (!states || change.status !== 'changed' || !change.id.startsWith('field-groups/')) return change
        return {...change, fields: acfFieldChanges(states.remote.get(change.id), states.local.get(change.id))}
      })
      return {changes, path, status: 'dry-run', types}
    }

    this.log(this.inSync ? 'All ACF objects already up to date.' : 'All ACF objects pushed.')
    return {path, status: 'success', types}
  }

  // The object's current revision, once it is checked to be the object this push read when it started.
  private async currentRevision(type: AcfObjectType, key: string): Promise<string | undefined> {
    let now: unknown
    let revision: string | undefined
    try {
      // The revision is push bookkeeping, not part of the state.
      const {revision: read, ...object} = await this.wp.get<Record<string, unknown> & {revision?: string}>(acfObjectEndpoint(type, key))
      now = canonicalAcf(object)
      revision = read
    } catch (error) {
      if (!isNotFoundError(error)) throw error
    }

    this.refuseChangedDuringPush({beforeState: this.beforeState, id: `${type}/${key}`, label: `"${key}"`, now, resource: 'acf', revision})
    return revision
  }

  private async loadObjects(dir: string): Promise<Array<Record<string, unknown>>> {
    return loadFiles<Record<string, unknown>>(dir, {
      extension: '.json',
      onSkip: (message) => { this.skipFile(message) },
      parse(raw) {
        const parsed: unknown = JSON.parse(raw)
        if (!isRecord(parsed) || getAcfKey(parsed) === null) {
          throw new Error('missing or invalid "key"')
        }

        return parsed
      },
    })
  }

  // POST alone covers create-or-update (the controller resolves that server-side via the
  // object's `key`), unlike snippet push there's no numeric-id PUT/404 fallback dance, and no
  // rename-on-push step since `key` is permanently stable.
  private async pushObject(type: AcfObjectType, object: Record<string, unknown>, task?: {output: string}): Promise<void> {
    const key = getAcfKey(object) ?? '(unknown)'

    if (this.dryRun) {
      this.wouldPush(key, task)

      return
    }

    try {
      // Read the object's current revision right before writing it, and send it back as
      // `expectedRevision`: WordPress refuses the write (412) if something else changed the
      // object in between, instead of this push silently overwriting it (#234). No revision to
      // condition on for an object that doesn't exist remotely yet (a first push, an upsert
      // create): falls back to today's unconditional write, same as before this existed.
      // That read alone would take in an edit made since this push started, so the object is first
      // compared with the state the push checked and saved for rollback.
      const expectedRevision = await this.currentRevision(type, key)
      const body: Record<string, unknown> = expectedRevision === undefined ? object : {...object, expectedRevision}

      this.noteWritten(`${type}/${key}`, await this.wp.post(acfEndpoint(type), body))
      if (task) task.output = `Pushed: ${key}`
    } catch (error) {
      this.reportTaskFailure(`Failed to push ${key}: ${errorMessage(error)}`, error, task)
    }
  }

  private async pushType(type: AcfObjectType, basePath: string): Promise<void> {
    const dir = join(basePath, type)
    const objects = await this.loadObjects(dir)
    if (objects.length === 0) return

    this.log(`Found ${objects.length} ${type} to push`)

    await this.writePlanned({
      id: (object) => `${type}/${getAcfKey(object)}`,
      items: objects,
      label: (object) => getAcfKey(object) ?? '(unknown)',
      plural: type,
      write: async (object, task) => this.pushObject(type, object, task),
    })
  }
}
