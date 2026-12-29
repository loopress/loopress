import {confirm} from '@inquirer/prompts'
import {Args, Flags} from '@oclif/core'
import {readdir, readFile, rm} from 'node:fs/promises'
import {basename, dirname, extname, join} from 'node:path'
import pMap from 'p-map'

import type {Snippet} from '../../resources/snippet/types.js'

import {isExcluded} from '../../adapters/files/exclude.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isInteractive} from '../../adapters/prompts/interactive.js'
import {putOrCreate} from '../../adapters/wordpress/put-or-create.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {numericPrefixKey} from '../../core/find-orphaned-files.js'
import {planRefusals, type PushChange, PushCommand, type PushRefusal, SavedButFailedError} from '../../core/push-command.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {buildMetaFile, handWrittenKeys, normalizeSnippet, SNIPPETS_ENDPOINT, stripPhpOpeningTag, unsupportedLocation} from '../../resources/snippet/format.js'
import {loadSnippets as loadSnippetsFromDisk} from '../../resources/snippet/load.js'
import {causeOf, errorCode, errorMessage, isRecord} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'
import {renameWithRetry} from '../../utils/rename-retry.js'
import {toSlug} from '../../utils/to-slug.js'
import {writeFileAtomic} from '../../utils/write-file-atomic.js'

type PushedSnippet = {
  id?: number | undefined
  name: string
}

type PushResult = {
  changes?: PushChange[]
  pruned?: PushedSnippet[]
  pushed: PushedSnippet[]
  status: 'dry-run' | 'success'
}

export default class Push extends PushCommand {
  static override args = {
    path: Args.string({description: 'Path to snippets directory (overrides project config)'}),
  }

  static override description =
    'Push snippets to WordPress'

  static override enableJsonFlag = true
  static override examples = ['$ lps snippet push', '$ lps snippet push ./snippets', '$ lps snippet push --prune']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
    prune: Flags.boolean({
      allowNo: true,
      default: false,
      description: 'Delete site snippets not present locally (they are kept by default, --no-prune is accepted)',
    }),
  }

  // The site's snippet at each sidecar id, read by planRefusals: its revision, or the read's error.
  // IDs created by this push, with the name each was created under.
  private readonly createdNames = new Map<number, string>()

  // True when the environment has no earlier snapshot: a sidecar id can then come from another
  // site (same WordPress post ids), so it is checked against the site's snippet at that id.
  private idsUnverified = false

  // No snippets directory at all: the run only reports, see `loadSnippets`.
  private noDirectory = false
  private readonly siteRevisions = new Map<Snippet, {error?: Error; revision?: string | undefined}>()
  // Local files that could not be read: their snippets are unknown, so nothing is pruned.
  private skippedFiles = 0

  async run(): Promise<PushResult> {
    const {args, flags} = await this.parse(Push)
    const {url} = this.siteConfig
    const path = resolveResourceDir('snippet', this.localConfig, args.path)

    this.log(`Pushing snippets to ${url}`)
    this.log(`Snippets path: ${path}`)

    const provider = getResourceStateProvider('snippet')
    const beforeState = await this.captureBeforePushState(provider, path)

    const loaded = await this.loadSnippets(path)
    const {duplicates, snippets} = this.withoutDuplicateIds(loaded)
    this.idsUnverified = await this.idsFromElsewhere('snippet')
    this.log(`Found ${pluralize(snippets.length, 'snippet')} to push`)

    const pushed: PushedSnippet[] = []
    let pruned: PushedSnippet[] = []
    const id = (snippet: Snippet) => (snippet.id === undefined ? `local:${basename(snippet.path)}` : String(snippet.id))
    const refused = await this.planRefusals(snippets, id)

    // Nothing was written from a missing directory: the drift baseline stays what the last real
    // push or pull recorded, so a site edit made since is still caught when the files come back.
    const failed = (count: number) => `${pluralize(count, 'snippet')} failed to push.`
    await this.applyPush({beforeState: this.noDirectory ? undefined : beforeState, dir: path, failed, leftOutFiles: true, provider}, async () => {
      await this.writePlanned({
        id,
        items: snippets,
        label: (snippet) => snippet.name,
        plural: 'snippets',
        refused,
        write: async (snippet, task) => {
          pushed.push({id: await this.pushSnippet(snippet, task), name: snippet.name})
        },
      })
      this.refuseInApply(duplicates)
      // A failed or refused snippet stops the push before any prune.
      if (this.failedCount > 0) return

      const keep = new Set<number>(loaded.flatMap((snippet) => (snippet.id === undefined ? [] : [snippet.id])))
      for (const snippet of pushed) if (snippet.id !== undefined) keep.add(snippet.id)
      pruned = flags.prune ? await this.pruneRemote(path, keep, loaded.length) : []
      if (this.dryRun && pruned.length > 0) this.countPush(pruned.length)
      if (!flags.prune) await this.reportSiteOnly(path, keep)
    })

    if (this.dryRun) return {changes: this.previewChanges, pruned, pushed, status: 'dry-run'}

    this.log(this.inSync ? 'All snippets already up to date.' : 'All snippets pushed.')
    return {pruned, pushed, status: 'success'}
  }

  private async currentSnippet(id: number): Promise<Record<string, unknown> | undefined> {
    try {
      return await this.wp.get<Record<string, unknown>>(`${SNIPPETS_ENDPOINT}/${id}`)
    } catch (error) {
      if (isNotFoundError(error)) return undefined
      throw error
    }
  }

  // Renames the local file pair to the `<id>-<slug>` convention used by `snippet pull` whenever
  // it doesn't already match (e.g. a hand-created `demo.php` with no id, or a stale slug after a rename).
  // This is a side effect of `push`: local files on disk are renamed, not just the remote snippet.
  private async ensureCanonicalFilename(snippet: Snippet, id: number, name: string): Promise<void> {
    const dir = dirname(snippet.path)
    const ext = extname(snippet.path)
    const currentBase = basename(snippet.path, ext)
    const canonicalBase = `${id}-${toSlug(name)}`

    const oldMetaPath = join(dir, `${currentBase}.json`)
    let existing: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(await readFile(oldMetaPath, 'utf8'))
      if (isRecord(parsed)) existing = parsed
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
    }

    // What the next pull writes, so that it finds nothing to change.
    const meta = buildMetaFile({...snippet, description: snippet.description ?? '', id, name}, handWrittenKeys(existing))

    // Persist the id against the *current* file pairing before renaming anything, so a
    // crash between the rename and the sidecar write still leaves a valid `<name>.<ext>` /
    // `<name>.json` pair with the id on disk, and a retried `snippet push` won't re-create
    // this snippet as a duplicate because it looks unlinked. Atomic: the MCP server copies the file
    // back to the project even from a run killed midway.
    await writeFileAtomic(oldMetaPath, meta)

    if (currentBase === canonicalBase) return

    const newPath = join(dir, `${canonicalBase}${ext}`)
    const newMetaPath = join(dir, `${canonicalBase}.json`)

    await renameWithRetry(snippet.path, newPath)
    await writeFileAtomic(newMetaPath, meta)
    await rm(oldMetaPath, {force: true})
  }

  // Ids of local files left out of this run on purpose (`exclude` in loopress.json): their site
  // snippet must stay.
  private async excludedIds(path: string): Promise<number[]> {
    const files = await readdir(path).catch(() => [] as string[])
    return files
      .filter((file) => isExcluded(join(path, file)))
      .flatMap((file) => {
        const key = numericPrefixKey(basename(file, extname(file)))
        return key === null ? [] : [Number(key)]
      })
  }

  private async loadSnippets(path: string): Promise<Snippet[]> {
    try {
      return await loadSnippetsFromDisk(path, (message) => {
        this.skippedFiles++
        this.skipFile(message)
      }, this.wp)
    } catch (error) {
      // No directory left (its last file deleted): no snippet, the site's ones are reported below.
      if (errorCode(causeOf(error)) === 'ENOENT') {
        this.noDirectory = true
        return []
      }

      this.error(errorMessage(error))
    }
  }

  // Why a real push must not write a snippet over the site's one at its sidecar id without
  // --overwrite: a location `snippet pull` refuses reads back as the type's default, so the drift
  // check can't see a move out of it; and with no earlier push to this environment, a snippet of
  // another name at that id may come from another site. The site's snippet is read once per
  // sidecar id, and its revision kept for the write (`expectedRevision`): WordPress refuses the
  // write (412) if something else changed the snippet since (#234). A read that fails fails that
  // snippet's write, not the plan.
  private async planRefusals(snippets: Snippet[], id: (snippet: Snippet) => string): Promise<PushRefusal[]> {
    if (this.dryRun) return []
    // The plan leaves those out, and a snippet it would refuse is never one of them.
    const unchanged = new Set(this.previewChanges.filter((change) => change.status === 'unchanged').map((change) => change.id))
    const site = new Map<Snippet, Record<string, unknown> | undefined>()
    for (const snippet of snippets) {
      if (snippet.id === undefined || unchanged.has(id(snippet))) continue
      try {
        // eslint-disable-next-line no-await-in-loop -- one read after the other, like the writes
        const raw = await this.currentSnippet(snippet.id)
        site.set(snippet, raw)
        this.siteRevisions.set(snippet, raw === undefined ? {} : {revision: normalizeSnippet(raw).revision})
      } catch (error) {
        this.siteRevisions.set(snippet, {error: error instanceof Error ? error : new Error(errorMessage(error))})
      }
    }

    return planRefusals(
      snippets,
      id,
      (snippet) => {
        const raw = site.get(snippet)
        return raw === undefined || snippet.id === undefined ? undefined : snippetRefusal(snippet, snippet.id, raw, this.idsUnverified)
      },
      this.overwrite,
    )
  }

  // `--prune`: a snippet on the site with no local file is deleted. Production asks first.
  private async pruneRemote(path: string, keep: Set<number>, localCount: number): Promise<PushedSnippet[]> {
    const orphans = await this.siteOnlySnippets(path, keep)

    if (this.skippedFiles > 0) {
      if (orphans.length > 0) this.warn(`Not pruning: ${pluralize(this.skippedFiles, 'local file')} could not be read, so the site's snippets cannot be compared safely.`)
      return []
    }

    if (localCount === 0 && orphans.length > 0) {
      this.error(
        `Refusing to prune: ${path} is missing or holds no snippet, so every snippet on ${this.siteConfig.url} would be deleted. ` +
          'Check the path, or push without --prune.',
      )
    }

    if (orphans.length === 0) return []

    const summary = `${pluralize(orphans.length, 'snippet')} on ${this.siteConfig.url} not present locally: ${orphans.map((o) => o.id + ' "' + o.name + '"').join(', ')}`
    if (this.dryRun) {
      this.log(`[dry-run] Would prune ${summary}`)
      return orphans
    }

    if (!this.yes && this.siteConfig.type === 'production') {
      if (!isInteractive()) {
        this.error(`Pushing would prune ${pluralize(orphans.length, 'site snippet')} but stdin is not a TTY. Re-run with --yes to confirm, or without --prune.`)
      }

      if (!(await confirm({default: false, message: `Prune ${summary}?`}))) {
        this.log('Kept the site snippets, nothing pruned.')
        return []
      }
    }

    await this.saveBeforeWriting(orphans.map((orphan) => String(orphan.id)))
    // One DELETE at a time: a failure stops the run with the rest untouched.
    const done = await pMap(orphans, async (orphan) => {
      await this.wp.delete(`${SNIPPETS_ENDPOINT}/${orphan.id}`)
      // Counted as it happens: a later failure still leaves this deletion in the report and the snapshot.
      this.countPush(1)
      return orphan
    }, {concurrency: 1})

    this.log(`Pruned ${summary}`)
    return done
  }

  private async pushSnippet(snippet: Snippet, task?: {output: string}): Promise<number | undefined> {
    if (this.dryRun) {
      this.wouldPush(snippet.name, task)
      return snippet.id
    }

    try {
      const {body, created} = await this.writeSnippet(snippet)

      let {id} = snippet
      if (created) {
        const createdSnippet = normalizeSnippet(body)
        id = createdSnippet.id
        this.createdNames.set(createdSnippet.id, createdSnippet.name)
        await this.ensureCanonicalFilename(snippet, createdSnippet.id, createdSnippet.name)
      } else if (id !== undefined) {
        await this.ensureCanonicalFilename(snippet, id, snippet.name)
      }

      // After the sidecar has its id: the snippet is on the site, the next push must not create it again.
      if (activationRefused(snippet, body)) {
        const reason = typeof body.activationError === 'string' ? `: ${body.activationError}` : ', without saying why'
        throw new SavedButFailedError(`the site saved it but refused to activate it${reason}`)
      }

      if (task) task.output = `Pushed: ${snippet.name}`
      return id
    } catch (error) {
      this.reportTaskFailure(`Failed to push ${snippet.name}: ${errorMessage(error)}`, error, task)
    }
  }

  // A push is additive: snippets created in wp-admin are not Loopress's to delete. When some are
  // left in place, say so once and how to delete them.
  private async reportSiteOnly(path: string, keep: Set<number>): Promise<void> {
    if (this.skippedFiles > 0) return
    let orphans: PushedSnippet[]
    try {
      orphans = await this.siteOnlySnippets(path, keep)
    } catch (error) {
      this.warn(`Could not list the site snippets to report: ${errorMessage(error)}`)
      return
    }

    if (orphans.length === 0) return
    this.log(
      `Left ${pluralize(orphans.length, 'site snippet')} in place, not present locally: ${orphans.map((o) => o.id + ' "' + o.name + '"').join(', ')}. ` +
        'Delete them with --prune, or `lps snippet rm <id>`.',
    )
  }

  private async siteOnlySnippets(path: string, keep: Set<number>): Promise<PushedSnippet[]> {
    const remote = (await this.wp.get<Array<Record<string, unknown>>>(SNIPPETS_ENDPOINT)).map((r) => normalizeSnippet(r))
    for (const id of await this.excludedIds(path)) keep.add(id)
    return remote.filter((snippet) => !keep.has(snippet.id)).map(({id, name}) => ({id, name}))
  }

  private toPayload(snippet: Snippet): Record<string, unknown> {
    return {
      active: snippet.active,
      // Only PHP files carry an editor-only `<?php` tag: an HTML snippet starting with an inline
      // `<?php ... ?>` block is its real content and must reach WordPress untouched.
      code: snippet.type === 'php' ? stripPhpOpeningTag(snippet.code) : snippet.code,
      // A pull leaves an empty description out of the sidecar: a missing one is pushed empty, never made up.
      description: snippet.description ?? '',
      insertMethod: snippet.insertMethod,
      location: snippet.location,
      name: snippet.name,
      priority: snippet.priority,
      shortcodeAttributes: snippet.shortcodeAttributes,
      tags: snippet.tags,
      type: snippet.type,
    }
  }

  // Two files claiming the same id would each PUT over that id, the last one silently replacing
  // the other on the site (seen after switching snippet provider, whose ids restart). Neither is
  // pushed, and the push fails, until the files are fixed by hand: `duplicates` are their paths.
  private withoutDuplicateIds(snippets: Snippet[]): {duplicates: string[]; snippets: Snippet[]} {
    const pathsById = new Map<number, string[]>()
    for (const {id, path} of snippets) {
      if (id !== undefined) pathsById.set(id, [...(pathsById.get(id) ?? []), path])
    }

    const duplicates: string[] = []
    const kept = snippets.filter((snippet) => {
      const paths = snippet.id === undefined ? [] : (pathsById.get(snippet.id) ?? [])
      if (paths.length < 2) return true
      duplicates.push(snippet.path)
      this.warn(`Skipping "${snippet.path}": id ${snippet.id} is also used by ${paths.filter((p) => p !== snippet.path).join(', ')}.`)
      return false
    })
    return {duplicates, snippets: kept}
  }

  // The write itself: the site's answer, and whether it created the snippet.
  private async writeSnippet(snippet: Snippet): Promise<{body: Record<string, unknown>; created: boolean}> {
    const payload = this.toPayload(snippet)

    // The snippet's revision, read by planRefusals before the writes, sent back as
    // `expectedRevision`: WordPress refuses the write (412) if something else changed the
    // snippet in between, instead of this push silently overwriting it (#234). No revision to
    // condition on when there's no known remote id yet (a first push): putPayload then equals
    // payload, and putOrCreate falls back to POST below exactly as before this existed. Kept
    // out of the POST body specifically (see postPayload): a spurious expectedRevision on a
    // create would be meaningless there.
    let putPayload: Record<string, unknown> = payload
    if (snippet.id !== undefined) {
      const site = this.siteRevisions.get(snippet)
      if (site?.error !== undefined) throw site.error
      const createdName = this.createdNames.get(snippet.id)
      if (createdName !== undefined && this.idsUnverified && createdName !== snippet.name) {
        throw new Error(`snippet ${snippet.id} was created earlier in this push as "${createdName}"`)
      }

      const {revision} = site ?? {}
      if (revision !== undefined) putPayload = {...payload, expectedRevision: revision}
    }

    // The id recorded locally may not exist on this site (e.g. a fresh install): putOrCreate
    // falls back to POST instead of failing, adopting whatever id the site assigns.
    const answer = await putOrCreate(this.wp, {
      id: snippet.id ?? null,
      payload: putPayload,
      postEndpoint: SNIPPETS_ENDPOINT,
      postPayload: payload,
      putEndpoint: (id) => `${SNIPPETS_ENDPOINT}/${id}`,
    })

    // Code Snippets tests the new code while the version it replaces is still loaded: an active
    // snippet that declares a function is refused as a duplicate of itself, and turned off. Off,
    // its code is tested alone, so the second answer is the real one.
    if (answer.created || snippet.id === undefined || !activationRefused(snippet, answer.body)) return answer
    const {revision} = answer.body
    const retryPayload = {...payload, ...(typeof revision === 'string' && {expectedRevision: revision})}
    try {
      return {body: await this.wp.put<Record<string, unknown>>(`${SNIPPETS_ENDPOINT}/${snippet.id}`, retryPayload), created: false}
    } catch (error) {
      // The first write is on the site all the same.
      throw new SavedButFailedError(errorMessage(error), {cause: error})
    }
  }
}

// The snippet is meant to be active and the site answers that it is not.
function activationRefused(snippet: Snippet, body: Record<string, unknown>): boolean {
  return snippet.active && body.active === false
}

// See Push.planRefusals: the site's snippet at the sidecar id `id` is `raw`.
function snippetRefusal(snippet: Snippet, id: number, raw: Record<string, unknown>, idsUnverified: boolean): string | undefined {
  const siteLocation = unsupportedLocation(raw)
  if (siteLocation !== null) {
    return (
      `${basename(snippet.path)}: snippet ${id} is at "${siteLocation}" on this site, a location with no Loopress equivalent: pushing would move it to "${snippet.location}". ` +
      'Pass --overwrite to move it anyway.'
    )
  }

  const {name} = normalizeSnippet(raw)
  return idsUnverified && name !== snippet.name
    ? `${basename(snippet.path)} has id ${id}, but snippet ${id} on this site is "${name}", not "${snippet.name}": the id may come from another site. Pass --overwrite to replace it anyway.`
    : undefined
}
