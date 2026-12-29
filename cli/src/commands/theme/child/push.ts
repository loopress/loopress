import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {join, resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import type {ResourceState} from '../../../core/diff-state.js'

import {hasExclusions, isExcluded} from '../../../adapters/files/exclude.js'
import {formatPageProblems} from '../../../adapters/files/html-files.js'
import {projectHasChildThemeFiles, resolveResourceDir} from '../../../adapters/files/resource-dirs.js'
import {sendSiteSnapshot} from '../../../adapters/state/site-snapshots.js'
import {readSnapshot} from '../../../adapters/state/snapshot-store.js'
import {activateTheme} from '../../../adapters/wordpress/capabilities.js'
import {logChanges, type PushChange, pushChanges, PushCommand} from '../../../core/push-command.js'
import {bundleThemeCss, type ThemeCss} from '../../../resources/child-theme/css.js'
import {CHILD_THEME_ENDPOINT, type ChildTheme, type Part, readLocalTemplates, type Template} from '../../../resources/child-theme/format.js'
import {CHILD_THEME_RESOURCE, cssBeforePush, cssHashState} from '../../../resources/child-theme/rollback.js'
import {childThemeProvider, childThemeSnapshotState} from '../../../resources/child-theme/state.js'
import {errorMessage} from '../../../utils/narrow.js'
import {pluralize} from '../../../utils/pluralize.js'

// The site's CSS is only known to a plugin that reports it (ChildTheme.css): `unknown` otherwise.
type CssChange = {id: string; status: 'unknown' | PushChange['status']}

type KeptFiles = {parts: Part[]; templates: Template[]}
type LocalChildTheme = {css: ThemeCss; parts: Part[]; templates: Template[]}

type ChildThemeChanges = {css: CssChange[]; parts: PushChange[]; templates: PushChange[]}

type PushResult = {
  active?: boolean
  blockStyles: string[]
  // Dry run only, against the child theme on the site. The child mirrors the project, so a file
  // it has and the project doesn't is `removed`.
  changes?: ChildThemeChanges
  customized?: string[]
  parts: string[]
  status: 'dry-run' | 'success'
  stylesheet?: string
  templates: string[]
  unknownBlocks?: string[]
}

export default class Push extends PushCommand {
  static override description =
    'Push templates, parts and theme CSS as a child theme, removing files deleted locally'

  static override enableJsonFlag = true
  static override examples = ['$ lps theme child push', '$ lps theme child push --dry-run']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
  }

  async run(): Promise<PushResult> {
    await this.parse(Push)
    const templatesPath = resolveResourceDir('template', this.localConfig)
    const partsPath = resolveResourceDir('part', this.localConfig)
    // Pushing would only create an empty child theme as a side effect.
    if (!projectHasChildThemeFiles(this.localConfig)) {
      this.error(`Nothing to push: no ${templatesPath}, ${partsPath}, ${resolveResourceDir('css', this.localConfig)} or ${resolveResourceDir('blockCss', this.localConfig)} directory.`)
    }

    this.log(`Pushing templates and parts to ${this.siteConfig.url}`)
    this.log(`Templates path: ${templatesPath}, parts path: ${partsPath}`)

    const {parts, problems, templates} = await readLocalTemplates(templatesPath, partsPath)
    const {css, problems: cssProblems} = await bundleThemeCss(
      resolveResourceDir('css', this.localConfig),
      resolveResourceDir('blockCss', this.localConfig),
    )
    problems.push(...cssProblems)
    if (problems.length > 0) {
      this.error(`Nothing was pushed, fix these files first:\n  ${formatPageProblems(problems)}`)
    }

    const names = {
      blockStyles: css.blocks.map((block) => block.name),
      parts: parts.map((part) => part.slug),
      templates: templates.map((template) => template.slug),
    }
    this.log(
      `Found ${pluralize(templates.length, 'template')}, ${pluralize(parts.length, 'part')}, ` +
        `${css.style ? 'a global stylesheet' : 'no global stylesheet'} and ${pluralize(css.blocks.length, 'block stylesheet')}`,
    )

    this.warnEnvironmentUrls([
      ...templates.map((template) => ({id: `templates/${template.slug}`, value: template.html})),
      ...parts.map((part) => ({id: `parts/${part.slug}`, value: part.html})),
    ])

    // The PUT replaces every file of the child theme: what the site has under a path this
    // environment excludes (loopress.json) is sent back as it is, so it is left alone.
    const kept = await this.keptFromSite(templatesPath, partsPath, templates, parts)

    if (this.dryRun) {
      const changes = childThemeChanges(await this.readChildTheme(), {css, parts, templates}, kept)
      logChanges((message) => { this.log(message); }, changes.templates, 'templates/')
      logChanges((message) => { this.log(message); }, changes.parts, 'parts/')
      logChanges((message) => { this.log(message); }, changes.css, 'css/')
      if (this.localConfig.activateChildTheme) {
        const {child} = (await this.capabilities()).theme
        if (child && !child.active) this.log(`[dry-run] Would activate ${child.stylesheet}.`)
      }

      return {...names, changes, status: 'dry-run'}
    }

    const {active, child} = await this.applyChildTheme({css, parts, templates}, kept, templatesPath)

    if (!active) {
      this.warn(
        `${child.stylesheet} is not the active theme, so nothing changed on the site yet. Run \`lps theme activate\`, or set "activateChildTheme": true in loopress.json.`,
      )
    }

    if (child.customized.length > 0) {
      this.warn(
        `Edited in the Site Editor, their database copy still wins over the pushed file: ${child.customized.join(', ')}. ` +
          'Clear their customizations in Appearance > Editor to use the pushed version.',
      )
    }

    // A warning, never a refusal: the block may come from a plugin active on another environment.
    const unknownBlocks = child.unknownBlocks ?? []
    if (unknownBlocks.length > 0) {
      this.warn(
        `No block registered on this site under these names, their CSS will never load: ${unknownBlocks.join(', ')}. ` +
          'Check the file name in theme/blocks/, or activate the plugin that provides the block.',
      )
    }

    return {
      ...names,
      active,
      customized: child.customized,
      status: 'success',
      stylesheet: child.stylesheet,
      unknownBlocks,
    }
  }

  // The plan is the dry run's comparison against the child theme on the site, its `removed`
  // files listed by the apply before the one PUT that writes and removes them all. The apply's
  // own snapshot is left out (no beforeState): writeChildThemeSnapshot stores this push's, with
  // the CSS its rollback needs.
  private async applyChildTheme(local: LocalChildTheme, kept: KeptFiles, templatesPath: string): Promise<{active: boolean; child: ChildTheme}> {
    const before = await this.childThemeBeforePush()
    const changes = before && childThemeChanges(before, local, kept)
    // Set by the apply's writes, which threw otherwise.
    const pushed: {active?: boolean; child?: ChildTheme} = {}
    await this.applyPush(
      {beforeState: undefined, ...(changes && {changes: planChanges(changes)}), dir: templatesPath, failed: () => 'The child theme failed to push.', provider: childThemeProvider},
      async () => {
        const written = await this.writeChildTheme(before, changes, local, kept)
        pushed.child = written
        pushed.active = written.active
        // Activated only when the project asks for it: a theme switch changes every per-theme
        // setting. Before the apply records the push, as it counts as a change for `lps push`'s
        // "Nothing to push".
        if (!written.active && this.localConfig.activateChildTheme) {
          const activation = await activateTheme(this.wp, written.stylesheet)
          this.countPush(1)
          pushed.active = true
          this.log(`Activated ${written.stylesheet} (was ${activation.previous}), as loopress.json's activateChildTheme asks.`)
        }
      },
    )
    if (!pushed.child) throw new Error('The child theme push wrote nothing.')
    return {active: pushed.active === true, child: pushed.child}
  }

  // The child theme right before the push, for its rollback snapshot. Best effort, like
  // captureBeforePushState: a failed read never blocks the push, it only leaves no restore point.
  private async childThemeBeforePush(): Promise<ChildTheme | undefined> {
    try {
      return await this.wp.get<ChildTheme>(CHILD_THEME_ENDPOINT)
    } catch (error) {
      this.warn(`Could not read the child theme for a rollback snapshot: ${errorMessage(error)}`)
      return undefined
    }
  }

  // `lps theme child rollback`'s restore point. The site only reports hashes of the CSS, so the
  // snapshot keeps the bundle this push sent (`afterCss`) and, when it can be told, the one the
  // site had before (`beforeCss`, the previous push's bundle, see cssBeforePush).
  private async childThemeUndo(before: ChildTheme, css: ThemeCss): Promise<ChildThemeUndo> {
    const beforeState = childThemeSnapshotState(before)
    let previous
    try {
      previous = await readSnapshot(resolve(process.cwd(), this.rootDir), CHILD_THEME_RESOURCE, this.siteConfig.name)
    } catch {
      // No earlier snapshot: the CSS before this push is only known when the site has none.
    }

    const beforeCss = cssBeforePush(beforeState, before.css !== undefined, previous)
    return {beforeState, payload: {afterCss: css, ...(beforeCss && {beforeCss})}}
  }

  // The PUT failed: with the site as it was before, there is nothing to undo. Otherwise, or when it
  // cannot be read, the undo point stays.
  private async dropUndoPointIfUnchanged(beforeState: ResourceState): Promise<void> {
    try {
      const now = childThemeSnapshotState(await this.wp.get<ChildTheme>(CHILD_THEME_ENDPOINT))
      if (isDeepStrictEqual(now, beforeState)) await this.dropUndoPoint(CHILD_THEME_RESOURCE)
    } catch {
      // The push's own error is the one to report.
    }
  }

  // The site's templates and parts under an excluded path the project doesn't push. Refuses when
  // the site can't be read: pushing blind would remove them.
  private async keptFromSite(templatesPath: string, partsPath: string, templates: Template[], parts: Part[]): Promise<{parts: Part[]; templates: Template[]}> {
    if (!hasExclusions()) return {parts: [], templates: []}
    const child = await this.readChildTheme()
    const localTemplates = new Set(templates.map((template) => template.slug))
    const localParts = new Set(parts.map((part) => part.slug))
    return {
      parts: child.parts.filter((part) => !localParts.has(part.slug) && isExcluded(join(partsPath, `${part.slug}.html`))),
      templates: child.templates.filter((template) => !localTemplates.has(template.slug) && isExcluded(join(templatesPath, `${template.slug}.html`))),
    }
  }

  // Same read and same refusal as previewRemote, one GET for templates, parts and CSS.
  private async readChildTheme(): Promise<ChildTheme> {
    try {
      return await this.wp.get<ChildTheme>(CHILD_THEME_ENDPOINT)
    } catch (error) {
      this.error(`The site would refuse this push: ${errorMessage(error)}`)
    }
  }

  // Writes the child theme and its rollback snapshot, unless the site's child theme already holds
  // every file as it is here (the plan). CSS the site cannot hash counts as changed.
  private async writeChildTheme(before: ChildTheme | undefined, changes: ChildThemeChanges | undefined, local: LocalChildTheme, kept: KeptFiles): Promise<ChildTheme> {
    if (changes && before?.exists && before.generatedCurrent === true && sameAssets(before.assets, local.css.assets) && isUpToDate(changes)) {
      this.countPush(0, 1)
      this.log(`Child theme ${before.stylesheet} already up to date.`)
      return before
    }

    const {css, parts, templates} = local
    const sent = {parts: [...parts, ...kept.parts], templates: [...templates, ...kept.templates]}
    const undo = before && (await this.childThemeUndo(before, css))
    if (before && undo) {
      const planned = childThemeSnapshotState({...before, ...sent, css: Object.fromEntries([...cssHashState(css)].map(([id, hash]) => [id.slice('css/'.length), String(hash)]))})
      await this.saveUndoPoint({beforeState: undo.beforeState, payload: () => Promise.resolve(undo.payload), planned, resource: CHILD_THEME_RESOURCE, writes: undefined})
    }

    let child: ChildTheme
    try {
      child = await this.wp.put<ChildTheme>(CHILD_THEME_ENDPOINT, {...css, ...sent})
    } catch (error) {
      if (undo) await this.dropUndoPointIfUnchanged(undo.beforeState)
      throw error
    }

    this.countPush(1)
    if (undo) await this.writeChildThemeSnapshot(undo, child)
    this.log(`Child theme ${child.stylesheet} written.`)
    return child
  }

  private async writeChildThemeSnapshot(undo: ChildThemeUndo, after: ChildTheme): Promise<void> {
    try {
      const snapshot = {...undo, afterState: childThemeSnapshotState(after), resource: CHILD_THEME_RESOURCE}
      await this.completeUndoPoint(snapshot)
      await sendSiteSnapshot(this.siteSnapshots, snapshot)
    } catch (error) {
      this.warnUncompleted(error)
    }
  }
}

// The state to put back, with the CSS the site had and the one this push sends.
type ChildThemeUndo = {beforeState: ResourceState; payload: Record<string, unknown>}

// The site's child theme against the project, file by file. Kept files are held back, they are
// neither changes nor removals.
function childThemeChanges(child: ChildTheme, {css, parts, templates}: LocalChildTheme, kept: KeptFiles): ChildThemeChanges {
  const localCss: ResourceState = new Map([...cssHashState(css)].map(([id, hash]) => [id.slice('css/'.length), hash]))
  const cssChanges: CssChange[] = child.css
    ? pushChanges(localCss, new Map(Object.entries(child.css)), {mirror: true})
    : localCss.keys().toArray().toSorted((a, b) => a.localeCompare(b)).map((id) => ({id, status: 'unknown'}))

  return {
    css: cssChanges,
    parts: withoutKept(pushChanges(bySlug([...parts, ...kept.parts]), bySlug(child.parts), {mirror: true}), kept.parts),
    templates: withoutKept(pushChanges(bySlug([...templates, ...kept.templates]), bySlug(child.templates), {mirror: true}), kept.templates),
  }
}

// The site reports its assets' hashes (a plugin older than this check does not: always written).
function sameAssets(remote: Record<string, string> | undefined, local: ThemeCss['assets']): boolean {
  if (!remote) return false
  const hashes = new Map(local.map((asset) => [asset.path, createHash('sha256').update(Buffer.from(asset.content, 'base64')).digest('hex')]))
  return Object.keys(remote).length === hashes.size && Object.entries(remote).every(([path, hash]) => hashes.get(path) === hash)
}

function isUpToDate(changes: ChildThemeChanges): boolean {
  return [...changes.css, ...changes.parts, ...changes.templates].every((change) => change.status === 'unchanged')
}

// The plan as one list, under the ids of the child theme's snapshot state (childThemeSnapshotState).
// CSS the site cannot hash would be written: changed.
function planChanges(changes: ChildThemeChanges): PushChange[] {
  return [
    ...changes.templates.map((change) => ({...change, id: `templates/${change.id}`})),
    ...changes.parts.map((change) => ({...change, id: `parts/${change.id}`})),
    ...changes.css.map((change): PushChange => ({id: `css/${change.id}`, status: change.status === 'unknown' ? 'changed' : change.status})),
  ]
}

function bySlug(files: Array<Part | Template>): ResourceState {
  return new Map(files.map(({slug, ...rest}) => [slug, rest]))
}

function withoutKept(changes: PushChange[], kept: Array<Part | Template>): PushChange[] {
  const slugs = new Set(kept.map((file) => file.slug))
  return changes.filter((change) => !slugs.has(change.id))
}
