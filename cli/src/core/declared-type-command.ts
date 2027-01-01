import {Args} from '@oclif/core'

import type {ResourceState} from './diff-state.js'
import type {CommandClass} from './php-files-command.js'

import {fileInside} from '../adapters/files/file-tree.js'
import {loadFiles} from '../adapters/files/load-files.js'
import {resolveResourceDir} from '../adapters/files/resource-dirs.js'
import {jsonFileContent} from '../adapters/files/write-json-file.js'
import {isApplicative404, isNotFoundError} from '../adapters/wordpress/wp-client.js'
import {type BrokenUrl, brokenUrlWarning, changedRewriteUrls, permalinkFront} from '../resources/broken-urls.js'
import {optionEndpoint} from '../resources/option/format.js'
import {errorMessage} from '../utils/narrow.js'
import {pluralize} from '../utils/pluralize.js'
import {LoopressCommand} from './base.js'
import {
  type DeclaredArgs,
  type DeclaredTypeSpec,
  fileExtension,
  formatDeclaredFile,
  itemEndpoint,
  parseDeclaredFile,
  type RegisteredItem,
  type RemoteDeclaredType,
  unknownKeysWarning,
} from './declared-type-format.js'
import {basenameKey} from './find-orphaned-files.js'
import {type PushChange, PushCommand} from './push-command.js'
import {getResourceStateProvider} from './resource-state.js'

// `lps cpt`, `lps taxonomy`, `lps meta`, `lps role` and `lps pattern`: the same push/pull/list/rm
// over a one-file-per-item directory (JSON, or the spec's own `file` format), built from the resource's DeclaredTypeSpec (same factory approach as
// php-files-command.ts). diff and rollback come from resourceDiffCommand/resourceRollbackCommand.

type LocalItem = {args: DeclaredArgs; slug: string}

type PushResult = {brokenUrls?: BrokenUrl[]; changes?: PushChange[]; path: string; pushed: string[]; status: 'dry-run' | 'success'}
type PullResult = {path: string; status: 'dry-run' | 'success'}
type RmResult = {removed: boolean; slug: string; status: 'aborted' | 'dry-run' | 'success'}

const SOURCE_LABELS: Record<RegisteredItem['source'], string> = {
  acf: 'ACF',
  cptui: 'CPT UI',
  loopress: 'Loopress',
  other: 'theme or plugin',
  wordpress: 'WordPress',
}

function pathArg(spec: DeclaredTypeSpec) {
  return Args.string({description: `Path to the ${spec.dir} directory (overrides project config)`})
}

// `brokenUrls` is left out of the JSON when nothing breaks, like `changes` on a real push.
function withBrokenUrls(brokenUrls: BrokenUrl[]): {brokenUrls?: BrokenUrl[]} {
  return brokenUrls.length > 0 ? {brokenUrls} : {}
}

export type DeclaredPushCommand = Omit<PushCommand, 'run'> & {run(): Promise<PushResult>}

export function declaredPushCommand(spec: DeclaredTypeSpec, description: string): CommandClass<DeclaredPushCommand> {
  class DeclaredPush extends PushCommand {
    static override args = {path: pathArg(spec)}
    static override description = description
    static override enableJsonFlag = true
    static override examples = [`$ lps ${spec.cliName} push`]
    static override flags = {...PushCommand.dryRunFlag, ...PushCommand.yesFlag}

    // The site's items as this push read them, checked (outside edits) and saved for rollback.
    private beforeState: ResourceState | undefined

    async run(): Promise<PushResult> {
      const {args} = await this.parse(DeclaredPush)
      const path = resolveResourceDir(spec.dirKind, this.localConfig, args.path)
      this.log(`Pushing ${spec.plural} to ${this.siteConfig.url}`)
      this.log(`Path: ${path}`)

      const provider = getResourceStateProvider(spec.cliName)
      const beforeState = await this.captureBeforePushState(provider, path)
      this.beforeState = beforeState

      const items = await loadFiles<LocalItem>(path, {
        extension: fileExtension(spec),
        onSkip: (message) => {
          this.skipFile(message)
        },
        parse: (raw, filePath) => parseDeclaredFile(spec, filePath, raw),
      })

      this.log(`Found ${pluralize(items.length, spec.noun, spec.plural)} to push`)
      for (const item of items) {
        const {slug} = item
        const warning = unknownKeysWarning(spec, item.args)
        if (warning) this.warn(`${slug}${fileExtension(spec)}: ${warning}`)
      }

      // Patterns carry block markup, the other declared types only registration arguments.
      if (spec.cliName === 'pattern') this.warnEnvironmentUrls(items.map((item) => ({id: `${spec.plural}/${item.slug}`, value: item.args})))

      const brokenUrls = await this.findBrokenUrls(items)
      for (const broken of brokenUrls) this.warn(brokenUrlWarning(broken))

      const pushed: string[] = []
      await this.applyPush(
        {beforeState, dir: path, failed: (count) => `${pluralize(count, spec.noun, spec.plural)} failed to push.`, leftOnSite: {noun: spec.noun, plural: spec.plural, rm: spec.cliName}, leftOutFiles: true, provider},
        async () => {
          const written = await this.writePlanned({
            id: (item) => item.slug,
            items,
            label: (item) => item.slug,
            plural: spec.plural,
            write: async (item, task) => this.pushItem(item, task),
          })
          pushed.push(...written)
        },
      )

      if (this.dryRun) return {...withBrokenUrls(brokenUrls), changes: this.previewChanges, path, pushed, status: 'dry-run'}

      this.log(this.inSync ? `All ${spec.plural} already up to date.` : `All ${spec.plural} pushed.`)
      return {...withBrokenUrls(brokenUrls), path, pushed, status: 'success'}
    }

    // The item's current revision, once it is checked to be the item this push read when it started.
    private async currentRevision(slug: string): Promise<string | undefined> {
      let current: RemoteDeclaredType | undefined
      try {
        current = await this.wp.get<RemoteDeclaredType>(itemEndpoint(spec, slug))
      } catch (error) {
        if (!isNotFoundError(error)) throw error
      }

      this.refuseChangedDuringPush({beforeState: this.beforeState, id: slug, label: `${spec.noun} "${slug}"`, now: current?.args, resource: spec.cliName, revision: current?.revision})
      return current?.revision
    }

    // Only post types and taxonomies have URLs of their own, and only with pretty permalinks. The
    // reads are advisory: when one fails, the push goes on without the warning.
    private async findBrokenUrls(items: LocalItem[]): Promise<BrokenUrl[]> {
      if (spec.cliName !== 'cpt' && spec.cliName !== 'taxonomy') return []

      try {
        const {value} = await this.wp.get<{value: string}>(optionEndpoint('permalink_structure'))
        const front = permalinkFront(value)
        if (front === undefined) return []

        const remote = await this.wp.get<RemoteDeclaredType[]>(spec.endpoint)
        return changedRewriteUrls(items, remote, spec.noun, {defaultPublic: spec.cliName === 'taxonomy', front})
      } catch {
        return []
      }
    }

    private async pushItem({args, slug}: LocalItem, task?: {output: string}): Promise<void> {
      if (this.dryRun) {
        this.wouldPush(slug, task)
        return
      }

      try {
        // Conditional write (#234), same as `menu push`: WordPress refuses it (412) if the item
        // changed since this read, itself compared with the state read when the push started. Slug,
        // reserved names and code arguments are checked there.
        // Undefined for a new item, which JSON leaves out.
        const expectedRevision = await this.currentRevision(slug)
        this.noteWritten(slug, await this.wp.post(spec.endpoint, {args, expectedRevision, slug}))
        if (task) task.output = `Pushed: ${slug}`
      } catch (error) {
        this.reportTaskFailure(`Failed to push ${slug}: ${errorMessage(error)}`, error, task)
      }
    }
  }

  return DeclaredPush
}

export type DeclaredPullCommand = Omit<LoopressCommand, 'run'> & {run(): Promise<PullResult>}

export function declaredPullCommand(spec: DeclaredTypeSpec, description: string): CommandClass<DeclaredPullCommand> {
  class DeclaredPull extends LoopressCommand {
    static override args = {path: pathArg(spec)}
    static override description = description
    static override enableJsonFlag = true
    static override examples = [`$ lps ${spec.cliName} pull`]
    static override flags = {...LoopressCommand.dryRunFlag, ...LoopressCommand.overwriteFlag, ...LoopressCommand.yesFlag}

    async run(): Promise<PullResult> {
      const {args} = await this.parse(DeclaredPull)
      const path = resolveResourceDir(spec.dirKind, this.localConfig, args.path)

      this.log(`Pulling ${spec.plural} from ${this.siteConfig.url}`)
      this.log(`Path: ${path}`)

      const remote = await this.wp.get<RemoteDeclaredType[]>(spec.endpoint)
      await this.pullDirectory(path, remote, {
        dryRunMessage: `Would pull ${pluralize(remote.length, spec.noun, spec.plural)} to ${path}`,
        // Only the arguments: the slug is the file name, the revision is push bookkeeping.
        // A JSON file that already says the same keeps its bytes (a one-line `supports`, its key order).
        async files(item) {
          const file = `${item.slug}${fileExtension(spec)}`
          return [{content: spec.file ? formatDeclaredFile(spec, item.args) : await jsonFileContent(fileInside(path, file), item.args), path: file}]
        },
        orphanReason: `in ${path} no longer present on WordPress`,
        orphans: {keep: new Set(remote.map(({slug}) => slug)), matcher: {extensions: [fileExtension(spec)], key: basenameKey}, resource: spec.cliName},
        pulledMessage: `Pulled ${pluralize(remote.length, spec.noun, spec.plural)} to ${path}`,
        title: ({slug}) => slug,
      })

      return {path, status: this.dryRun ? 'dry-run' : 'success'}
    }
  }

  return DeclaredPull
}

export type DeclaredListCommand = Omit<LoopressCommand, 'run'> & {run(): Promise<RegisteredItem[]>}

// `countLabel` renders the item's count: "3 published" for a post type, "3 terms" for a taxonomy,
// nothing when it returns an empty string.
export function declaredListCommand(
  spec: DeclaredTypeSpec,
  description: string,
  countLabel: (count: number) => string,
): CommandClass<DeclaredListCommand> {
  class DeclaredList extends LoopressCommand {
    static override description = description
    static override enableJsonFlag = true
    static override examples = [`$ lps ${spec.cliName} list`]

    async run(): Promise<RegisteredItem[]> {
      const items = await this.wp.get<RegisteredItem[]>(spec.registeredEndpoint)

      for (const item of items) {
        const attached = item.objectTypes && item.objectTypes.length > 0 ? `, on ${item.objectTypes.join(', ')}` : ''
        const count = countLabel(item.count)
        const counted = count ? ', ' + count : ''
        const granted = item.grants && item.grants.length > 0 ? `, grants ${item.grants.join(', ')}` : ''
        this.log(`${item.slug} (${item.label}): ${SOURCE_LABELS[item.source]}${counted}${attached}${granted}`)
        if (item.conflict) {
          this.warn(`${item.slug}: declared in ${spec.dir}/ but already registered by ${SOURCE_LABELS[item.source]}, the Loopress version is skipped`)
        }
      }

      return items
    }
  }

  return DeclaredList
}

export type DeclaredRmCommand = Omit<LoopressCommand, 'run'> & {run(): Promise<RmResult>}

// The only way a Loopress item leaves WordPress: push never deletes (see Push Deletion Rules in
// the product docs). The local file is left alone, same as `hook rm`. `keptNote` says what
// happens to what used it ("Its posts stay in the database, hidden until it's pushed again.").
export function declaredRmCommand(spec: DeclaredTypeSpec, description: string, keptNote: string): CommandClass<DeclaredRmCommand> {
  class DeclaredRm extends LoopressCommand {
    static override aliases = [`${spec.cliName}:remove`]
    static override args = {
      slug: Args.string({description: `The ${spec.noun} slug, its ${spec.dir}/ file name without ${fileExtension(spec)}`, required: true}),
    }

    static override description = description
    static override enableJsonFlag = true
    static override examples = [`$ lps ${spec.cliName} rm <slug>`, `$ lps ${spec.cliName} remove <slug> --yes`]
    static override flags = {...LoopressCommand.dryRunFlag, ...LoopressCommand.yesFlag}

    async run(): Promise<RmResult> {
      const {args} = await this.parse(DeclaredRm)
      const {slug} = args
      const {url} = this.siteConfig

      const {status} = await this.applyRm({
        dryRun: `[dry-run] Would remove ${spec.noun} ${slug} from ${url}`,
        id: slug,
        provider: getResourceStateProvider(spec.cliName),
        question: `Remove ${spec.noun} ${slug} from ${url}? ${keptNote}`,
        refusal: `Removing ${spec.noun} ${slug} needs confirmation. Re-run with --yes.`,
        removed: `Removed ${spec.noun} ${slug} from ${url}. ${keptNote}`,
        remove: async () => {
          try {
            await this.wp.delete(itemEndpoint(spec, slug))
          } catch (error) {
            const notFound = `${spec.noun.charAt(0).toUpperCase()}${spec.noun.slice(1)} not found`
            if (isApplicative404(error, notFound)) this.error(`${spec.noun} ${slug} is not managed by Loopress on ${url}.`)
            throw error
          }

          return true
        },
      })

      return {removed: status === 'success', slug, status}
    }
  }

  return DeclaredRm
}
