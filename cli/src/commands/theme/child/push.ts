import {Buffer} from 'node:buffer'
import {join, resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import type {ResourceState} from '../../../core/diff-state.js'

import {hasExclusions, isExcluded} from '../../../adapters/files/exclude.js'
import {formatPageProblems} from '../../../adapters/files/html-files.js'
import {projectHasChildThemeFiles, resolveResourceDir} from '../../../adapters/files/resource-dirs.js'
import {sendSiteSnapshot} from '../../../adapters/state/site-snapshots.js'
import {readSnapshot} from '../../../adapters/state/snapshot-store.js'
import {activateTheme} from '../../../adapters/wordpress/capabilities.js'
import {isClientError} from '../../../adapters/wordpress/wp-client.js'
import {logChanges, type PushChange, pushChanges, PushCommand} from '../../../core/push-command.js'
import {bundleThemeCss, type ThemeCss} from '../../../resources/child-theme/css.js'
import {CHILD_THEME_ENDPOINT, type ChildTheme, type OutsideChange, type Part, readLocalTemplates, type Template} from '../../../resources/child-theme/format.js'
import {nameOutsideChanges, noOutsideCheckMessage, readServerFiles, type ServerFile, sha256Base64, undoneByPush} from '../../../resources/child-theme/outside-changes.js'
import {CHILD_THEME_RESOURCE, cssBeforePush, cssHashState, sha256} from '../../../resources/child-theme/rollback.js'
import {childThemeProvider, childThemeSnapshotState} from '../../../resources/child-theme/state.js'
import {errorMessage} from '../../../utils/narrow.js'
import {pluralize} from '../../../utils/pluralize.js'

// The site's CSS is only known to a plugin that reports it (ChildTheme.css): `unknown` otherwise.
type CssChange = {id: string; status: 'unknown' | PushChange['status']}

type KeptFiles = {parts: Part[]; templates: Template[]}
type LocalChildTheme = {css: ThemeCss; parts: Part[]; templates: Template[]}

type ChildThemeChanges = {css: CssChange[]; parts: PushChange[]; templates: PushChange[]}

type PushResult = {
  // Dry run only: the child theme the push would activate.
  activates?: string
  active?: boolean
  blockStyles: string[]
  // Dry run only, against the child theme on the site. The child mirrors the project, so a file
  // it has and the project doesn't is `removed`.
  changes?: ChildThemeChanges
  customized?: string[]
  // Dry run only, when there are some: the files changed by hand on the server that the push would undo.
  outsideChanges?: OutsideChange[]
  parts: string[]
  // Dry run only: the push writes although no listed file changes.
  rewrites?: boolean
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

    const before = await this.readChildTheme()
    // The PUT replaces every file of the child theme: what the site has under a path this
    // environment excludes (loopress.json) is sent back as it is, so it is left alone.
    const kept = keptFromSite(before, templatesPath, partsPath, {css, parts, templates})
    const changes = childThemeChanges(before, {css, parts, templates}, kept)
    const outside = await this.guardOutsideChanges(before, changes, {css, parts, templates}, kept)

    if (this.dryRun) return {...names, ...(await this.previewChildTheme({before, changes, kept, local: {css, parts, templates}, outside})), status: 'dry-run'}

    const {active, child} = await this.applyChildTheme({before, changes, kept, local: {css, parts, templates}, outside}, templatesPath)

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
  private async applyChildTheme(plan: ChildThemePlan, templatesPath: string): Promise<{active: boolean; child: ChildTheme}> {
    // Set by the apply's writes, which threw otherwise.
    const pushed: {active?: boolean; child?: ChildTheme} = {}
    await this.applyPush(
      {beforeState: undefined, changes: planChanges(plan.changes), dir: templatesPath, failed: () => 'The child theme failed to push.', provider: childThemeProvider},
      async () => {
        const written = await this.writeChildTheme(plan)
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

  // `lps theme child rollback`'s restore point. The site only reports hashes of the CSS, so the
  // snapshot keeps the bundle this push sent (`afterCss`) and, when it can be told, the one the
  // site had before (`beforeCss`, the previous push's bundle, see cssBeforePush). `serverFiles`: the
  // files changed by hand on the server that this push replaces, whole.
  private async childThemeUndo(before: ChildTheme, css: ThemeCss, outside: OutsideChange[]): Promise<ChildThemeUndo> {
    const serverFiles = await readServerFiles(this.wp, before, outside)
    const beforeState = childThemeSnapshotState(before)
    let previous
    try {
      previous = await readSnapshot(resolve(process.cwd(), this.rootDir), CHILD_THEME_RESOURCE, this.siteConfig.name)
    } catch {
      // No earlier snapshot: the CSS before this push is only known when the site has none.
    }

    const paths = new Set(outside.map((change) => change.path))
    const beforeCss = cssBeforePush(beforeState, before.css !== undefined, previous, {assets: before.assets, outside: paths})
    // A restored stylesheet may use an asset of the site's: without the CSS bundle of before this
    // push, the rollback only sends the assets this push sends.
    const lost = lostAssets(before.assets, css.assets, paths)
    if (!beforeCss && lost.length > 0 && serverFiles.some(({path}) => path === 'style.css' || /^blocks\/.+\.css$/u.test(path))) {
      throw new Error(
        `A rollback could restore the CSS edited on the server but not the files it may use, so nothing was pushed: ${lost.join(', ')}. ` +
          'Bring the CSS edits into the project, or add these files to it, then push again.',
      )
    }

    const tooLarge = restoreOverLimit(before, beforeCss ?? css, serverFiles)
    if (tooLarge !== undefined) {
      // Files that exist nowhere else must come back with one command. Without any, the site only
      // lowered its limits since: refusing would also block the push that makes the theme smaller.
      if (serverFiles.length > 0) {
        throw new Error(`${tooLarge}, so nothing was pushed. Move large files changed on the server out of the child theme, or raise that filter, then push again.`)
      }

      this.warn(`${tooLarge}: raise that filter before you roll back.`)
    }

    return {beforeState, payload: {afterCss: css, ...(beforeCss && {beforeCss}), ...(serverFiles.length > 0 && {serverFiles})}}
  }

  // The PUT failed: with the site as it was before, there is nothing to undo. Otherwise, or when it
  // cannot be read, the undo point stays.
  private async dropUndoPointIfUnchanged(beforeState: ResourceState, error: unknown): Promise<void> {
    try {
      // Refused by the site before it wrote, whatever moved there meanwhile.
      if (isClientError(error)) {
        await this.dropUndoPoint(CHILD_THEME_RESOURCE)
        return
      }

      const now = childThemeSnapshotState(await this.wp.get<ChildTheme>(CHILD_THEME_ENDPOINT))
      if (isDeepStrictEqual(now, beforeState)) await this.dropUndoPoint(CHILD_THEME_RESOURCE)
    } catch {
      // The push's own error is the one to report.
    }
  }

  // Files added, edited or deleted by hand on the server that this push would undo: it stops on them
  // before any write, --overwrite goes on and names them. Returned for the snapshot to keep them.
  private async guardOutsideChanges(child: ChildTheme, changes: ChildThemeChanges, local: LocalChildTheme, kept: KeptFiles): Promise<OutsideChange[]> {
    if (!child.exists) return []
    if (child.outsideChanges === undefined) {
      this.warn(noOutsideCheckMessage(this.siteConfig.url))
      return []
    }

    // A file whose content the read does not tell, that the site could not list either (no recorded
    // hash): an edit made there may be behind it.
    const listed = new Set(child.outsideChanges.map(({path}) => path))
    const unlisted = untrusted(child).filter((path) => !listed.has(path)).map((path): OutsideChange => ({path, status: 'edited'}))
    const unsure = child.recorded === false ? planChanges(changes).filter((change) => change.status === 'changed').map((change) => change.id) : []
    if (unsure.length > 0) {
      this.warn(`The last push recorded no file hashes on ${this.siteConfig.url} (an older plugin), so an edit made there by hand to these files cannot be told from your own changes: ${unsure.join(', ')}. The next pushes will tell.`)
    }

    const outside = undoneByPush({...child, outsideChanges: [...child.outsideChanges, ...unlisted]}, pushedPaths(child, changes, local, kept))
    if (outside.length === 0) return []
    const names = nameOutsideChanges(outside)
    if (this.overwrite) {
      this.log(`${this.dryRun ? '[dry-run] Would undo' : 'Undoing'} what changed on the server since the last push: ${names}`)
      return outside
    }

    await this.stopOnOutsideChange(
      `Files of ${child.stylesheet} changed on ${this.siteConfig.url} outside Loopress since the last push, this push would undo: ${names}. ` +
        'Bring what you want to keep into the project, or pass --overwrite: the rollback snapshot of the push then keeps them.',
    )
    return outside
  }

  // What the real push would do, printed and returned without writing.
  private async previewChildTheme({before, changes, local, outside}: ChildThemePlan): Promise<Pick<PushResult, 'activates' | 'changes' | 'outsideChanges' | 'rewrites'>> {
    logChanges((message) => { this.log(message); }, changes.templates, 'templates/')
    logChanges((message) => { this.log(message); }, changes.parts, 'parts/')
    logChanges((message) => { this.log(message); }, changes.css, 'css/')
    // Written although every listed file is unchanged: an asset or a generated file differs.
    const rewrites = isUpToDate(changes) && !holdsPush(before, local.css, changes, outside)
    if (rewrites) this.log('[dry-run] Would write the child theme again: its assets or generated files differ.')
    const {child} = this.localConfig.activateChildTheme ? (await this.capabilities()).theme : {}
    const activates = child && !child.active ? child.stylesheet : undefined
    if (activates !== undefined) this.log(`[dry-run] Would activate ${activates}.`)

    return {
      ...(activates !== undefined && {activates}),
      changes,
      ...(outside.length > 0 && {outsideChanges: outside}),
      ...(rewrites && {rewrites}),
    }
  }

  private async putChildTheme(body: Record<string, unknown>): Promise<ChildTheme> {
    // No retry: after a lost answer, a second PUT is refused by its own `expectedFiles`, and that 409 would
    // drop the undo point of a write that did happen.
    const child = await this.wp.put<ChildTheme>(CHILD_THEME_ENDPOINT, body, {retry: {limit: 0}})
    for (const warning of child.warnings ?? []) this.warn(warning)
    return child
  }

  // Same read and same refusal as previewRemote, one GET for templates, parts and CSS. A real push
  // stops too, even with --overwrite: it replaces the whole folder, so it must know what is in it.
  private async readChildTheme(): Promise<ChildTheme> {
    try {
      return await this.wp.get<ChildTheme>(CHILD_THEME_ENDPOINT)
    } catch (error) {
      this.error(`The site would refuse this push: ${errorMessage(error)}`)
    }
  }

  // Writes the child theme and its rollback snapshot, unless the site's child theme already holds
  // every file as it is here (the plan). CSS the site cannot hash counts as changed.
  private async writeChildTheme({before, changes, kept, local, outside}: ChildThemePlan): Promise<ChildTheme> {
    const {css, parts, templates} = local
    const sent = {parts: [...parts, ...kept.parts], templates: [...templates, ...kept.templates]}
    const body = {...css, ...(before.files && {expectedFiles: before.files}), ...sent}
    if (holdsPush(before, css, changes, outside)) {
      this.countPush(0, 1)
      this.log(`Child theme ${before.stylesheet} already up to date.`)
      // Same bytes, so nothing to undo: the write only records their hashes, which the site lacks or
      // holds for older content (an edit made there, since brought into the project).
      const stale = before.outsideChanges !== undefined && (before.outsideChanges.length > 0 || before.recorded === false)
      return stale ? this.putChildTheme(body) : before
    }

    const undo = await this.childThemeUndo(before, css, outside)
    const planned = childThemeSnapshotState({
      ...before,
      ...sent,
      css: Object.fromEntries([...cssHashState(css)].map(([id, hash]) => [id.slice('css/'.length), String(hash)])),
      outsideChanges: [],
    })
    await this.saveUndoPoint({beforeState: undo.beforeState, payload: () => Promise.resolve(undo.payload), planned, required: outside.length > 0, resource: CHILD_THEME_RESOURCE, writes: undefined})

    let child: ChildTheme
    try {
      child = await this.putChildTheme(body)
    } catch (error) {
      await this.dropUndoPointIfUnchanged(undo.beforeState, error)
      throw error
    }

    this.countPush(1)
    await this.writeChildThemeSnapshot(undo, child)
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

// What a push does, from one read of the site. `outside`: the changes made there by hand it undoes.
type ChildThemePlan = {before: ChildTheme; changes: ChildThemeChanges; kept: KeptFiles; local: LocalChildTheme; outside: OutsideChange[]}

// The site's templates and parts under an excluded path the project doesn't push.
function keptFromSite(child: ChildTheme, templatesPath: string, partsPath: string, local: LocalChildTheme): KeptFiles {
  if (!hasExclusions()) return {parts: [], templates: []}
  const localTemplates = new Set(local.templates.map((template) => template.slug))
  const localParts = new Set(local.parts.map((part) => part.slug))
  return {
    parts: child.parts.filter((part) => !localParts.has(part.slug) && isExcluded(join(partsPath, `${part.slug}.html`))),
    templates: child.templates.filter((template) => !localTemplates.has(template.slug) && isExcluded(join(templatesPath, `${template.slug}.html`))),
  }
}

// The files of the child theme this push writes (`sent`), and the ones it leaves byte for byte as the
// site has them (`same`). style.css and theme.json are always written, generated from the parent.
function pushedPaths(child: ChildTheme, changes: ChildThemeChanges, local: LocalChildTheme, kept: KeptFiles): {same: Set<string>; sent: Set<string>} {
  const sent = new Set(['style.css', 'theme.json'])
  const same = new Set(child.generatedCurrent === true ? ['style.css', 'theme.json'] : [])
  const files = [
    ...changes.templates.map(({id, status}) => ({path: `templates/${id}.html`, status})),
    ...changes.parts.map(({id, status}) => ({path: `parts/${id}.html`, status})),
    ...changes.css.map(({id, status}) => ({path: id, status})),
  ]
  for (const {path, status} of files) {
    if (status !== 'removed') sent.add(path)
    if (status !== 'unchanged') same.delete(path)
    else if (path !== 'style.css') same.add(path)
  }

  for (const {content, path} of local.css.assets) {
    sent.add(path)
    if (sha256Base64(content) === child.files?.[path]) same.add(path)
  }

  for (const {slug} of kept.templates) same.add(`templates/${slug}.html`)
  for (const {slug} of kept.parts) same.add(`parts/${slug}.html`)
  for (const path of untrusted(child)) same.delete(path)
  return {same, sent}
}

// The files the read does not tell the content of. Unreadable ones are reported with empty markup:
// they look unchanged. A template or part whose markup does not match its hash changed between the
// two reads of the site: what was compared is not what is there.
function untrusted(child: ChildTheme): string[] {
  const unreadable = Object.entries(child.files ?? {}).flatMap(([path, hash]) => (hash === 'unreadable' ? [path] : []))
  const markup = [
    ...child.templates.map(({html, slug}) => ({html, path: `templates/${slug}.html`})),
    ...child.parts.map(({html, slug}) => ({html, path: `parts/${slug}.html`})),
  ]
  const moved = markup.flatMap(({html, path}) => (child.files?.[path] !== undefined && child.files[path] !== sha256(html) ? [path] : []))
  return [...unreadable, ...moved]
}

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

// Why the site would refuse restoreChildTheme's PUT, counted as the plugin does (one file, then all
// of them): a saved server file replaces the other copy of its path.
function restoreOverLimit(before: ChildTheme, css: ThemeCss, serverFiles: ServerFile[]): string | undefined {
  const sizes = new Map<string, number>([['style.css', Buffer.byteLength(css.style)]])
  for (const {html, slug} of before.templates) sizes.set(`templates/${slug}.html`, Buffer.byteLength(html))
  for (const {html, slug} of before.parts) sizes.set(`parts/${slug}.html`, Buffer.byteLength(html))
  for (const block of css.blocks) sizes.set(`blocks/${block.name}.css`, Buffer.byteLength(block.css))
  for (const {content, path} of [...css.assets, ...serverFiles]) sizes.set(path, Buffer.from(content, 'base64').length)

  const {maxFileBytes = Infinity, maxTotalBytes = Infinity} = before
  const large = [...sizes].find(([, size]) => size > maxFileBytes)
  if (large) {
    return `A rollback of this push would send ${large[0]}, ${large[1]} bytes, over the ${maxFileBytes} byte limit per file of the site (loopress_max_file_bytes filter)`
  }

  const total = sizes.values().reduce((sum, size) => sum + size, 0)
  return total > maxTotalBytes
    ? `A rollback of this push would send ${total} bytes, over the ${maxTotalBytes} byte limit of the site (loopress_max_files_total_bytes filter)`
    : undefined
}

// The site's assets this push removes or replaces, the ones saved for a rollback aside.
function lostAssets(remote: Record<string, string> | undefined, local: ThemeCss['assets'], saved: ReadonlySet<string>): string[] {
  const hashes = new Map(local.map((asset) => [asset.path, sha256Base64(asset.content)]))
  return Object.entries(remote ?? {}).flatMap(([path, hash]) => (saved.has(path) || hashes.get(path) === hash ? [] : [path]))
}

// The site reports its assets' hashes (a plugin older than this check does not: always written).
function sameAssets(remote: Record<string, string> | undefined, local: ThemeCss['assets']): boolean {
  if (!remote) return false
  const hashes = new Map(local.map((asset) => [asset.path, sha256Base64(asset.content)]))
  return Object.keys(remote).length === hashes.size && Object.entries(remote).every(([path, hash]) => hashes.get(path) === hash)
}

// The child theme on the site already holds every byte the push would send.
function holdsPush(child: ChildTheme, css: ThemeCss, changes: ChildThemeChanges, outside: OutsideChange[]): boolean {
  return child.exists && child.generatedCurrent === true && outside.length === 0 && sameAssets(child.assets, css.assets) && isUpToDate(changes)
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
