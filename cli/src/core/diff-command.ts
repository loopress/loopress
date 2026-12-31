import {Args, Flags, ux} from '@oclif/core'
import {join, resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import pMap from 'p-map'

import type {MissingIntegration} from '../adapters/wordpress/capabilities.js'

import {sendCloudReport} from '../adapters/cloud/cloud.js'
import {hasExclusions, isExcluded, withoutExclusions} from '../adapters/files/exclude.js'
import {formatPageProblems} from '../adapters/files/html-files.js'
import {resolveResourceDir} from '../adapters/files/resource-dirs.js'
import {SITE_REQUEST_CONCURRENCY, WpClient} from '../adapters/wordpress/wp-client.js'
import {configManager} from '../config/project-config.manager.js'
import {localApiNamespace} from '../resources/api-namespace.js'
import {bundleThemeCss} from '../resources/child-theme/css.js'
import {CHILD_THEME_ENDPOINT, type ChildTheme} from '../resources/child-theme/format.js'
import {compareOutsideFiles, noBaselineMessage, noOutsideCheckMessage, outsideChangeStates, withoutUnreadable} from '../resources/child-theme/outside-changes.js'
import {cssHashState} from '../resources/child-theme/rollback.js'
import {composerLocalState, composerRemoteState, normalizeComposerState} from '../resources/dependencies/composer-state.js'
import {errorMessage} from '../utils/narrow.js'
import {pluralize} from '../utils/pluralize.js'
import {LoopressCommand} from './base.js'
import {compareStates, indentPatch, isEmptyDiff, type ResourceState, type StateChange, type StateDiff} from './diff-state.js'
import {getResourceStateProvider, type ResourceStateProvider} from './resource-state.js'

const c = ux.colorize

async function readOutsideChanges(wp: WpClient, label: string): Promise<ChildTheme> {
  const child = await wp.get<ChildTheme>(CHILD_THEME_ENDPOINT)
  if (child.exists && child.outsideChanges === undefined) throw new UncheckedError(noOutsideCheckMessage(label))
  return child
}

async function remoteNamespaceState(wp: WpClient): Promise<ResourceState> {
  return new Map([['namespace', (await wp.get<{namespace: string}>('loopress/v1/api-namespace')).namespace]])
}

// The site only reports a hash of each stylesheet of the child theme.
async function remoteCssState(wp: WpClient): Promise<ResourceState> {
  const {css} = await wp.get<ChildTheme>(CHILD_THEME_ENDPOINT)
  if (css === undefined) throw new Error('This version of the Loopress plugin does not report the theme CSS, update it.')
  return new Map(Object.entries(css))
}

export type ResourceDiffJson = {
  added: string[]
  changed: StateChange[]
  error?: string
  // Excluded from this environment in loopress.json: left out of the comparison, not drift.
  heldBack?: string[]
  // Set with --skip-unsupported: the site can't hold the resource, which was not compared.
  reason?: string
  removed: string[]
  status?: 'skipped'
  // Not compared, or only in part, as the site cannot report it: never "in sync".
  unchecked?: boolean
}

export type DiffJson = {
  drift: boolean
  left: string
  resources: Record<string, ResourceDiffJson>
  right: string
}

export type DiffTarget = {
  // The local state with the environment's excluded files listed too: what it has more than
  // `right` is held back.
  heldBackFrom?: (() => Promise<ResourceState>) | undefined
  // Why the comparison, once made, may miss changes: warned, and never "in sync".
  incomplete?: (() => Promise<string | undefined>) | undefined
  // A site-only id whose file would sit under an excluded path: held back too, not removed.
  isHeldBack?: ((id: string) => boolean) | undefined
  left: () => Promise<ResourceState>
  // Only between two sites, see ResourceStateProvider.matchPeer.
  matchPeer?: ((own: ResourceState, peer: ResourceState) => ResourceState) | undefined
  // Set when `right` is the local files: reads them like the site's where the files leave a decision to the site.
  matchSite?: ((local: ResourceState, remote: ResourceState) => ResourceState) | undefined
  resource: string
  right: () => Promise<ResourceState>
  // The project doesn't use this resource and a site can't hold it (no plugin for it, or a
  // classic theme for Global Styles): reported as skipped instead of making the run inconclusive.
  skip?: boolean
  title: string
  // The resource is used by the project and skipped for the site's sake: with --skip-unsupported,
  // or always for Global Styles on a classic theme.
  unsupported?: {fix?: string | undefined; missing: MissingIntegration; reason: string}
  // Without --skip-unsupported: the site can't hold a resource the project uses. Reported as the
  // failure, instead of the raw error the site answers when asked for it.
  unsupportedError?: string
}

// `left` is always the primary environment. `right` is a second environment (`--against`) or
// the local tracked files.
export type DiffSides = {
  againstWp: undefined | WpClient
  leftLabel: string
  // The header's name for the right side: "local files", not "local", since the local
  // environment is itself named "local" ("Comparing local → local").
  rightHeading: string
  rightLabel: string
  warn: (message: string) => void
}

// `stateDiff` is set for a resource that was compared, `json.error` for one that could not be.
type ComputedDiff = {json: ResourceDiffJson; resource: string; skipped?: boolean; stateDiff?: StateDiff; title: string; unchecked?: boolean; unsupported?: DiffTarget['unsupported']}

// Thrown by a side the site cannot report: left out with a warning, and the run never says "in sync".
class UncheckedError extends Error {
  override name = 'UncheckedError'
}

// Shared machinery for `lps diff` and the per-resource `lps <resource> diff` commands: the
// `--against` flag, resolving the two sides, turning a provider into a comparison target, and
// running + rendering the comparison with a CI-friendly exit code.
export abstract class DiffCommand extends LoopressCommand {
  // Spread into each concrete command's `static flags`, same pattern as PushCommand.dryRunFlag.
  static againstFlag = {
    against: Flags.string({
      description: 'Compare the primary environment against this second environment instead of against local files',
    }),
  }

  static override honorsExclude = true

  // An error with no exit code of its own (a broken loopress.json) would end with oclif's default,
  // 1, which means drift here: nothing was compared, so it is 2.
  override async catch(err: Error & {exitCode?: number; oclif?: {exit?: number}}): Promise<unknown> {
    if (err.oclif?.exit === undefined && err.exitCode === undefined) err.oclif = {...err.oclif, exit: 2}
    return super.catch(err)
  }

  // The files of the child theme changed by hand on the server, templates and parts aside: against
  // what the last push wrote, or against the other environment's.
  protected childThemeFilesTarget(sides: DiffSides): DiffTarget {
    const {againstWp} = sides
    // Read once: both sides come from the same answers.
    let read: Promise<[ChildTheme, ChildTheme | undefined]> | undefined
    const sites = async () => {
      read ??= Promise.all([readOutsideChanges(this.wp, sides.leftLabel), againstWp && readOutsideChanges(againstWp, sides.rightLabel)])
      return read
    }

    const states = async () => {
      const [own, other] = await sites()
      if (other) return withoutUnreadable(compareOutsideFiles(own, other))
      const {pushed, site} = outsideChangeStates(own)
      return withoutUnreadable({left: site, right: pushed})
    }

    return {
      async incomplete() {
        const [own, other] = await sites()
        const unrecorded = [
          ...(own.exists && own.recorded === false ? [sides.leftLabel] : []),
          ...(other?.exists && other.recorded === false ? [sides.rightLabel] : []),
        ]
        const {unreadable} = await states()
        const reasons = [
          ...(unrecorded.length > 0 ? [noBaselineMessage(unrecorded.join(' and '))] : []),
          ...(unreadable.length > 0 ? [`These files of the child theme cannot be read, so they are not compared: ${unreadable.join(', ')}.`] : []),
        ]
        return reasons.length > 0 ? reasons.join(' ') : undefined
      },
      left: async () => (await states()).left,
      resource: 'child-theme-files',
      right: async () => (await states()).right,
      title: 'Child theme files changed on the server',
    }
  }

  protected composerTarget(sides: DiffSides): DiffTarget {
    // resolve(), not join(): an absolute `rootDir` in loopress.json must stay absolute rather
    // than being prefixed with the cwd, so Composer is read from the same place as the
    // file-backed resources.
    const localRoot = resolve(process.cwd(), this.rootDir)
    const {againstWp} = sides
    return {
      left: async () => normalizeComposerState(await composerRemoteState(this.wp)),
      resource: 'composer',
      right: againstWp ? async () => normalizeComposerState(await composerRemoteState(againstWp)) : async () => normalizeComposerState(await composerLocalState(localRoot)),
      title: 'Composer',
    }
  }

  // The bundle a push would send, against what the child theme holds. Not a provider: its files
  // live in two directories, `theme/css/` and `theme/blocks/`.
  protected cssTarget(sides: DiffSides): DiffTarget {
    const {againstWp} = sides
    const local = async (): Promise<ResourceState> => {
      const {css, problems} = await bundleThemeCss(resolveResourceDir('css', this.localConfig), resolveResourceDir('blockCss', this.localConfig))
      if (problems.length > 0) throw new Error(formatPageProblems(problems))
      return new Map([...cssHashState(css)].map(([id, hash]) => [id.slice('css/'.length), hash]))
    }

    return {
      left: async () => remoteCssState(this.wp),
      resource: 'css',
      right: async () => (againstWp ? remoteCssState(againstWp) : local()),
      title: 'Theme CSS',
    }
  }

  // The REST namespace of the REST routes: loopress.json's api.namespace against the site's.
  protected namespaceTarget(sides: DiffSides): DiffTarget {
    const {againstWp} = sides
    return {
      left: async () => remoteNamespaceState(this.wp),
      resource: 'api-namespace',
      right: againstWp ? async () => remoteNamespaceState(againstWp) : () => Promise.resolve(new Map([['namespace', localApiNamespace(this.localConfig)]])),
      title: 'API namespace',
    }
  }

  // Turns a directory-backed provider into a target; `dirOverride` is the optional `[PATH]`
  // arg the per-resource commands accept.
  protected providerTarget(provider: ResourceStateProvider, sides: DiffSides, dirOverride?: string): DiffTarget {
    if (dirOverride !== undefined && sides.againstWp) {
      this.error('A [PATH] argument cannot be combined with --against: --against compares two environments, not local files.')
    }

    const dir = resolveResourceDir(provider.dirKind, this.localConfig, dirOverride)
    const {againstWp} = sides
    const holdsBack = againstWp === undefined && hasExclusions()
    // With exclusions, the local side may read the site too (an excluded file keeps the site's
    // copy): both sides then share one response, so a site change between two reads can't show
    // up as drift.
    const wp = holdsBack ? sharedReads(this.wp) : this.wp
    // A local file that could not be read is missing from the comparison (from both sides for
    // options, whose site side reads the files too): inconclusive, never "in sync".
    const complete = async (read: (onWarn: (message: string) => void) => Promise<ResourceState>): Promise<ResourceState> => {
      const unread: string[] = []
      const state = await read((message) => {
        if (message.startsWith('Skipping "')) unread.push(message.slice('Skipping '.length))
        else sides.warn(message)
      })
      if (unread.length > 0) throw new Error(`${pluralize(unread.length, 'file')} could not be read: ${unread.join(', ')}`)
      return state
    }

    return {
      // Only against local files: they are what an exclude glob names.
      heldBackFrom: holdsBack ? async () => withoutExclusions(async () => provider.local(dir, () => {/* no progress output */}, wp)) : undefined,
      isHeldBack: holdsBack ? (id) => excludedFileFor(dir, id, provider) : undefined,
      left: async () => complete(async (onWarn) => provider.remote(wp, onWarn, dir)),
      resource: provider.resource,
      right: async () => complete(async (onWarn) => (againstWp ? provider.remote(againstWp, onWarn, dir) : provider.local(dir, onWarn, wp))),
      // Local files against the site only: two sites compare what each one reports.
      matchPeer: againstWp ? provider.matchPeer?.bind(provider) : undefined,
      matchSite: againstWp ? undefined : provider.matchSite?.bind(provider),
      title: provider.title,
    }
  }

  // Runs every target (concurrently), prints a git-style section per resource in target order,
  // a tally, and the verdict, then returns the structured result. Exit code: 1 on drift, 2
  // when a resource could not be compared (inconclusive), so the command doubles as a CI gate.
  protected async report(targets: DiffTarget[], sides: DiffSides): Promise<DiffJson> {
    this.out(`Comparing ${c('bold', sides.leftLabel)} ${c('dim', '→')} ${c('bold', sides.rightHeading)}\n`)

    const results = await pMap(targets, async (target) => this.computeResource(target, sides), {concurrency: SITE_REQUEST_CONCURRENCY})

    // Every resource failing the same way (site down, bad credentials) is one problem: say it
    // once instead of once per resource.
    const sharedError = sharedFailure(results.map((result) => result.json.error))
    if (sharedError !== undefined) {
      // Named, since some resources may have compared fine (one that needs no request).
      const failedTitles = results.filter((result) => result.json.error !== undefined).map((result) => result.title)
      this.out(c('red', `error (${failedTitles.join(', ')}): ${sharedError}`))
    }

    let drift = false
    let failed = false
    let compared = 0
    let added = 0
    let removed = 0
    let changed = 0

    const checked = results.filter((result) => !result.skipped)
    for (const result of checked) {
      if (result.stateDiff === undefined) {
        failed = true
        this.renderFailure(result.title, result.json.error, sharedError)
        continue
      }

      compared += 1
      added += result.json.added.length
      removed += result.json.removed.length
      changed += result.json.changed.length
      this.renderSection(result.title, result.stateDiff, result.unchecked)
      if (!isEmptyDiff(result.stateDiff)) drift = true
    }

    this.renderHeldBack(checked, sides.leftLabel)

    const unsupported = this.renderSkipped(results.filter((result) => result.skipped))

    this.out(`\n${compared} compared: ${changed} changed, ${added} added, ${removed} removed`)
    if (failed) this.out(c('red', 'Some resources could not be compared; this run is inconclusive.'))
    else if (drift) this.out(c('yellow', 'Drift detected.'))
    else if (results.some((result) => result.unchecked)) this.out(c('yellow', 'No drift found in what could be compared.'))
    else this.out(c('green', 'Everything is in sync.'))

    if (unsupported.length > 0) this.warn(`Skipped, the site can't hold them, not compared:\n  ${unsupported.join('\n  ')}`)

    if (failed) process.exitCode = 2
    else if (drift) process.exitCode = 1

    return {drift, left: sides.leftLabel, resources: Object.fromEntries(results.map((result) => [result.resource, result.json])), right: sides.rightLabel}
  }

  // Best-effort, like `recordDeployment`: when a token is present, sends the console the verdict
  // and the changed items (resource, id, change kind, never contents). Silent on any failure, and
  // it never touches the exit code or the `--json` output.
  protected async reportDrift(result: DiffJson): Promise<void> {
    const items = Object.entries(result.resources).flatMap(([resource, diff]) => [
      ...diff.added.map((id) => ({change: 'added', id, resource})),
      ...diff.removed.map((id) => ({change: 'removed', id, resource})),
      ...diff.changed.map(({id}) => ({change: 'changed', id, resource})),
    ])
    const inconclusive = Object.values(result.resources).some((diff) => diff.error !== undefined || diff.unchecked)
    let status = result.drift ? 'drift' : 'clean'
    if (inconclusive) status = 'inconclusive'

    await sendCloudReport({
      // reporting must never change the diff's outcome
      body: () => ({exitCode: process.exitCode ?? 0, items, status, url: this.siteConfig.url}),
      environment: this.siteConfig,
      path: '/drift-reports',
    })
  }

  protected resolveSides(against: string | undefined): DiffSides {
    if (against === this.siteConfig.name) {
      this.error('--against must be a different environment from the one being compared.')
    }

    return {
      againstWp: against ? this.wpForEnvironment(against) : undefined,
      leftLabel: this.siteConfig.name,
      rightHeading: against ?? 'local files',
      rightLabel: against ?? 'local',
      warn: (message) => {
        this.warn(message)
      },
    }
  }

  // Every `lps diff` variant resolves to this structured report (narrowing oclif's
  // `run(): Promise<any>`), so tests and callers get a typed result off `.run()`.
  abstract override run(): Promise<DiffJson>

  // Fetches and compares one target. No output (so targets can run concurrently); `report`
  // renders `stateDiff` afterwards in a fixed order.
  private async computeResource(
    target: DiffTarget,
    sides: DiffSides,
  ): Promise<ComputedDiff> {
    const empty = {added: [], changed: [], removed: []}
    if (target.skip) {
      return {
        json: {...empty, reason: target.unsupported?.reason ?? 'not configured', status: 'skipped'},
        resource: target.resource,
        skipped: true,
        title: target.title,
        unsupported: target.unsupported,
      }
    }

    if (target.unsupportedError) {
      return {json: {...empty, error: target.unsupportedError}, resource: target.resource, title: target.title}
    }

    try {
      const [leftState, rightState, fullState] = await Promise.all([target.left(), target.right(), target.heldBackFrom?.()])
      // Whole items: only in the unfiltered local files, or only on the site under an excluded path.
      const heldBackItems = [
        ...(fullState ? fullState.keys().filter((id) => !rightState.has(id)).toArray() : []),
        ...leftState.keys().filter((id) => !rightState.has(id) && !fullState?.has(id) && target.isHeldBack?.(id) === true),
      ]
      for (const id of heldBackItems) leftState.delete(id)
      // An item an excluded file is part of (a block's view.js): compared with the site's copy of
      // that file, held back when the local one differs.
      const heldBackFiles = fullState ? rightState.keys().filter((id) => fullState.has(id) && !isDeepStrictEqual(fullState.get(id), rightState.get(id))).toArray() : []
      const heldBack = [...heldBackItems, ...heldBackFiles].toSorted((a, b) => a.localeCompare(b))
      const stateDiff = compareStates(
        target.matchPeer?.(leftState, rightState) ?? leftState,
        target.matchPeer?.(rightState, leftState) ?? target.matchSite?.(rightState, leftState) ?? rightState,
        {left: `${sides.leftLabel} (site)`, right: sides.againstWp ? `${sides.rightLabel} (site)` : sides.rightLabel})
      const incomplete = await target.incomplete?.()
      if (incomplete) sides.warn(incomplete)
      const unchecked = incomplete ? {unchecked: true} : {}
      return {
        json: {added: stateDiff.added, changed: stateDiff.changed, removed: stateDiff.removed, ...(heldBack.length > 0 && {heldBack}), ...unchecked},
        ...unchecked,
        resource: target.resource,
        stateDiff,
        title: target.title,
      }
    } catch (error) {
      const message = errorMessage(error)
      if (error instanceof UncheckedError) {
        sides.warn(message)
        return {json: {...empty, reason: message, status: 'skipped', unchecked: true}, resource: target.resource, skipped: true, title: target.title, unchecked: true}
      }

      return {json: {...empty, error: message}, resource: target.resource, title: target.title}
    }
  }

  private out(message: string): void {
    if (!this.jsonEnabled()) this.log(message)
  }

  private renderFailure(title: string, error: string | undefined, sharedError: string | undefined): void {
    // Already printed once by `report` when every failure is the same.
    if (sharedError !== undefined) return
    const errorLabel = c('red', `error: ${String(error)}`)
    this.out(`${c('bold', title)}  ${errorLabel}`)
  }

  // Its own group, after the comparison: excluded items are never drift, but a feature held back
  // from an environment must stay visible there.
  private renderHeldBack(results: Array<{json: ResourceDiffJson; title: string}>, envName: string): void {
    const held = results.flatMap(({json: {heldBack}, title}) => (heldBack ? [{heldBack, title}] : []))
    if (held.length === 0) return
    this.out(c('bold', `\nHeld back from ${envName} (exclude in loopress.json), not compared`))
    for (const {heldBack, title} of held) this.out(c('dim', `  ${title}: ${heldBack.join(', ')}`))
  }

  private renderSection(title: string, stateDiff: StateDiff, unchecked = false): void {
    if (isEmptyDiff(stateDiff)) {
      this.out(`${c('bold', title)}  ${unchecked ? c('yellow', 'only partly checked, see the warning') : c('dim', 'in sync')}`)
      return
    }

    this.out(c('bold', title))
    for (const id of stateDiff.added) this.out(c('green', `  + ${id}`))
    for (const id of stateDiff.removed) this.out(c('red', `  - ${id}`))
    for (const change of stateDiff.changed) {
      this.out(c('yellow', `  ~ ${change.id}`))
      this.out(indentPatch(change.patch))
    }
  }

  // The skipped resources' lines. Returns the --skip-unsupported ones for the final warning.
  private renderSkipped(skipped: ComputedDiff[]): string[] {
    const warnings: string[] = []
    for (const {title, unchecked, unsupported} of skipped) {
      if (unchecked) {
        this.out(`${c('bold', title)}  ${c('yellow', 'not checked, see the warning')}`)
        continue
      }

      if (!unsupported) {
        this.out(`${c('bold', title)}  ${c('dim', 'not configured, skipped')}`)
        continue
      }

      const {fix, reason} = unsupported
      const note = `${reason}, skipped`
      this.out(`${c('bold', title)}  ${c('dim', note)}`)
      const fixSentence = fix ? ` ${fix}.` : ''
      warnings.push(`${title}: ${reason}.${fixSentence}`)
    }

    return warnings
  }

  private wpForEnvironment(envName: string): WpClient {
    const env = configManager.getEnvironment(this.projectId, envName)
    if (!env) {
      this.error(`Environment "${envName}" not found in this project.`)
    }

    if (!env.appPassword) {
      this.error(`No credentials configured for "${envName}". Run \`lps project config\` to add them.`)
    }

    return new WpClient(env.url, env.appPassword, env)
  }
}

// Builds the `lps <resource> diff` command class for one directory-backed resource. They differ
// only in wording and which provider they target, so the whole body lives here.
// `command` is the CLI topic when it isn't the resource key (e.g. `theme style` for theme-style).
export function resourceDiffCommand(
  resource: string,
  options: {command?: string; description: string; pathNoun: string},
): typeof DiffCommand {
  const command = options.command ?? resource
  class ResourceDiff extends DiffCommand {
    static override args = {
      path: Args.string({description: `Path to ${options.pathNoun} (overrides project config)`}),
    }

    static override description = options.description
    static override enableJsonFlag = true
    static override examples = [
      `$ lps ${command} diff`,
      `$ lps ${command} diff --env staging`,
      `$ lps ${command} diff --env staging --against production`,
    ]

    static override flags = {...DiffCommand.againstFlag}

    async run(): Promise<DiffJson> {
      const {args, flags} = await this.parse(ResourceDiff)
      const sides = this.resolveSides(flags.against)
      const targets = [this.providerTarget(getResourceStateProvider(resource), sides, args.path)]
      if (resource === 'route') targets.push(this.namespaceTarget(sides))
      return this.report(targets, sides)
    }
  }

  return ResourceDiff
}

// The id is the file's path under the resource directory for most resources (a slug, an API
// route), without its extension: a provider whose ids don't follow that names the file itself
// (`fileName`), one with an extension is tried with it only, and one without (a block folder)
// with the bare path and every extension resource files use.
const RESOURCE_FILE_EXTENSIONS = ['.json', '.php', '.html']

export function excludedFileFor(dir: string, id: string, provider: Pick<ResourceStateProvider, 'fileExtension' | 'fileName'>): boolean {
  if (provider.fileName) {
    const fileName = provider.fileName(id)
    return fileName !== undefined && isExcluded(join(dir, fileName))
  }

  const extensions = provider.fileExtension === undefined ? ['', ...RESOURCE_FILE_EXTENSIONS] : [provider.fileExtension]
  return extensions.some((extension) => isExcluded(join(dir, `${id}${extension}`)))
}

// The one error every failed resource shares, when more than one failed (see `report`).
function sharedFailure(errors: Array<string | undefined>): string | undefined {
  const failures = errors.filter((error) => error !== undefined)
  const distinct = new Set(failures)
  return failures.length > 1 && distinct.size === 1 ? failures[0] : undefined
}

// A client whose plain GETs are read once per path and shared, for the lifetime of one
// resource comparison. Every other call goes to `wp` unchanged.
export function sharedReads(wp: WpClient): WpClient {
  const reads = new Map<string, Promise<unknown>>()
  const get = async (path: string, options?: Parameters<WpClient['get']>[1]): Promise<unknown> => {
    if (options !== undefined) return wp.get(path, options)
    let read = reads.get(path)
    if (read === undefined) {
      read = wp.get(path)
      reads.set(path, read)
    }

    return read
  }

  // Every other WpClient method goes to `wp` itself, with its own state.
  return new Proxy(wp, {
    get(target, property, receiver) {
      if (property === 'get') return get
      const value: unknown = Reflect.get(target, property, receiver)
      return value
    },
  })
}
