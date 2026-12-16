import {confirm} from '@inquirer/prompts'
import {Args, Flags} from '@oclif/core'
import {readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {basename, dirname, extname, join} from 'node:path'
import pMap from 'p-map'

import {isExcluded} from '../../lib/exclude.js'
import {numericPrefixKey} from '../../lib/find-orphaned-files.js'
import {isInteractive} from '../../lib/interactive.js'
import {loadSnippets as loadSnippetsFromDisk} from '../../lib/load-snippets.js'
import {causeOf, errorCode, errorMessage, isRecord} from '../../lib/narrow.js'
import {type PushChange, PushCommand} from '../../lib/push-command.js'
import {putOrCreate} from '../../lib/put-or-create.js'
import {getResourceStateProvider} from '../../lib/resource-state.js'
import {isNotFoundError} from '../../lib/wp-client.js'
import {type LoopressSnippetMetadata} from '../../types/snippet.generated.js'
import {type Snippet} from '../../types/snippet.js'
import {pluralize} from '../../utils/pluralize.js'
import {renameWithRetry} from '../../utils/rename-retry.js'
import {normalizeSnippet, SNIPPETS_ENDPOINT, stripPhpOpeningTag, unsupportedLocation} from '../../utils/snippet-format.js'
import {toSlug} from '../../utils/to-slug.js'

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
    'Push local snippet files to WordPress. Local snippet files created or updated remotely are renamed on disk to the `<id>-<slug>` convention.'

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

  // True when the environment has no earlier snapshot: a sidecar id can then come from another
  // site (same WordPress post ids), so it is checked against the site's snippet at that id.
  private idsUnverified = false

  // No snippets directory at all: the run only reports, see `loadSnippets`.
  private noDirectory = false
  // Local files that could not be read: their snippets are unknown, so nothing is pruned.
  private skippedFiles = 0

  async run(): Promise<PushResult> {
    const {args, flags} = await this.parse(Push)
    const {url} = this.siteConfig
    const path = this.resolveSnippetsPath(args.path)

    this.log(`Pushing snippets to ${url}`)
    this.log(`Snippets path: ${path}`)

    const provider = getResourceStateProvider('snippet')
    const beforeState = await this.captureBeforePushState(provider, path)

    const loaded = await this.loadSnippets(path)
    const snippets = this.withoutDuplicateIds(loaded)
    this.idsUnverified = await this.idsFromElsewhere('snippet')
    this.log(`Found ${pluralize(snippets.length, 'snippet')} to push`)

    const pushed: PushedSnippet[] = []

    await this.runPushTasks(
      this.skipUnchanged(snippets, (snippet) => (snippet.id === undefined ? `local:${basename(snippet.path)}` : String(snippet.id)), 'snippets'),
      (snippet) => snippet.name,
      async (snippet, task) => {
        const id = await this.pushSnippet(snippet, task)
        pushed.push({id, name: snippet.name})
      },
    )

    if (this.failedCount > 0) {
      await this.writeAfterPushSnapshot(provider, path, beforeState)
      this.error(`${pluralize(this.failedCount, 'snippet')} failed to push.`)
    }

    const keep = new Set<number>(loaded.flatMap((snippet) => (snippet.id === undefined ? [] : [snippet.id])))
    for (const {id} of pushed) if (id !== undefined) keep.add(id)
    const pruned = flags.prune ? await this.pruneRemote(path, keep, loaded.length) : []
    if (pruned.length > 0) this.countPush(pruned.length)
    if (!flags.prune) await this.reportSiteOnly(path, keep)

    // Nothing was written from a missing directory: the drift baseline stays what the last real
    // push or pull recorded, so a site edit made since is still caught when the files come back.
    if (!this.noDirectory) await this.writeAfterPushSnapshot(provider, path, beforeState)

    this.failOnLeftOutFiles()

    if (this.dryRun) return {changes: this.previewChanges, pruned, pushed, status: 'dry-run'}

    await this.recordSuccess()
    this.log(this.inSync ? 'All snippets already up to date.' : 'All snippets pushed.')
    return {pruned, pushed, status: 'success'}
  }

  // The site's snippet at a sidecar id, checked before writing over it. Returns its revision.
  private async checkSiteSnippet(snippet: Snippet, id: number): Promise<string | undefined> {
    const raw = await this.currentSnippet(id)
    const current = raw === undefined ? undefined : normalizeSnippet(raw)
    // A location snippet pull refuses reads back as the type's default, so the drift check
    // can't see it: refuse here rather than move the snippet out of it.
    const siteLocation = raw === undefined ? null : unsupportedLocation(raw)
    if (siteLocation !== null && !this.overwrite) {
      throw new Error(
        `${basename(snippet.path)}: snippet ${id} is at "${siteLocation}" on this site, a location with no Loopress equivalent: pushing would move it to "${snippet.location}". ` +
          'Pass --overwrite to move it anyway.',
      )
    }

    if (current !== undefined && this.idsUnverified && current.name !== snippet.name) {
      throw new Error(
        `${basename(snippet.path)} has id ${id}, but snippet ${id} on this site is "${current.name}", not "${snippet.name}": the id may come from another site. ` +
          'Pass --overwrite to replace it anyway.',
      )
    }

    return current?.revision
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

    // Spread, not rebuilt: keys the CLI doesn't know about survive, in their original order.
    const meta = {...existing, id, name, type: snippet.type} satisfies LoopressSnippetMetadata

    // Persist the id against the *current* file pairing before renaming anything, so a
    // crash between the rename and the sidecar write still leaves a valid `<name>.<ext>` /
    // `<name>.json` pair with the id on disk, and a retried `snippet push` won't re-create
    // this snippet as a duplicate because it looks unlinked.
    await writeFile(oldMetaPath, JSON.stringify(meta, null, 2) + '\n')

    if (currentBase === canonicalBase) return

    const newPath = join(dir, `${canonicalBase}${ext}`)
    const newMetaPath = join(dir, `${canonicalBase}.json`)

    await renameWithRetry(snippet.path, newPath)
    await writeFile(newMetaPath, JSON.stringify(meta, null, 2) + '\n')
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
      })
    } catch (error) {
      // No directory left (its last file deleted): no snippet, the site's ones are reported below.
      if (errorCode(causeOf(error)) === 'ENOENT') {
        this.noDirectory = true
        return []
      }

      this.error(errorMessage(error))
    }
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

    // One DELETE at a time: a failure stops the run with the rest untouched.
    const done = await pMap(orphans, async (orphan) => {
      await this.wp.delete(`${SNIPPETS_ENDPOINT}/${orphan.id}`)
      return orphan
    }, {concurrency: 1})

    this.log(`Pruned ${summary}`)
    return done
  }

  private async pushSnippet(snippet: Snippet, task?: {output: string}): Promise<number | undefined> {
    if (this.dryRun) {
      if (task) task.output = `[dry-run] Would push: ${snippet.name}`
      return snippet.id
    }

    try {
      const payload = this.toPayload(snippet)

      // Read the snippet's current revision right before writing it, and send it back as
      // `expectedRevision`: WordPress refuses the write (412) if something else changed the
      // snippet in between, instead of this push silently overwriting it (#234). No revision to
      // condition on when there's no known remote id yet (a first push): putPayload then equals
      // payload, and putOrCreate falls back to POST below exactly as before this existed. Kept
      // out of the POST body specifically (see postPayload): a spurious expectedRevision on a
      // create would be meaningless there.
      let putPayload: Record<string, unknown> = payload
      if (snippet.id !== undefined) {
        const revision = await this.checkSiteSnippet(snippet, snippet.id)
        if (revision !== undefined) putPayload = {...payload, expectedRevision: revision}
      }

      // The id recorded locally may not exist on this site (e.g. a fresh install): putOrCreate
      // falls back to POST instead of failing, adopting whatever id the site assigns.
      const {body, created} = await putOrCreate(this.wp, {
        id: snippet.id ?? null,
        payload: putPayload,
        postEndpoint: SNIPPETS_ENDPOINT,
        postPayload: payload,
        putEndpoint: (id) => `${SNIPPETS_ENDPOINT}/${id}`,
      })

      let {id} = snippet
      if (created) {
        const createdSnippet = normalizeSnippet(body)
        id = createdSnippet.id
        await this.ensureCanonicalFilename(snippet, createdSnippet.id, createdSnippet.name)
      } else if (id !== undefined) {
        await this.ensureCanonicalFilename(snippet, id, snippet.name)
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
  // pushed, and the push fails, until the files are fixed by hand.
  private withoutDuplicateIds(snippets: Snippet[]): Snippet[] {
    const pathsById = new Map<number, string[]>()
    for (const {id, path} of snippets) {
      if (id !== undefined) pathsById.set(id, [...(pathsById.get(id) ?? []), path])
    }

    return snippets.filter((snippet) => {
      const paths = snippet.id === undefined ? [] : (pathsById.get(snippet.id) ?? [])
      if (paths.length < 2) return true
      this.failedCount++
      this.warn(`Skipping "${snippet.path}": id ${snippet.id} is also used by ${paths.filter((p) => p !== snippet.path).join(', ')}.`)
      return false
    })
  }
}
