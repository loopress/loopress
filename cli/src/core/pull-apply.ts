import {confirm} from '@inquirer/prompts'
import {Listr} from 'listr2'
import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {mkdir, realpath, rm, writeFile} from 'node:fs/promises'
import {basename, dirname, join, relative, resolve, sep} from 'node:path'
import pMap from 'p-map'

import type {CommandContext} from '../ports/command-context.js'

import {fileInside, listFiles, readOptional} from '../adapters/files/file-tree.js'
import {isInteractive} from '../adapters/prompts/interactive.js'
import {readLastSeen} from '../adapters/state/last-seen.js'
import {findLocalChanges} from '../adapters/state/local-changes.js'
import {withoutSpinner} from '../render/spinner.js'
import {pluralize} from '../utils/pluralize.js'
import {keyedFiles, type OrphanMatcher} from './find-orphaned-files.js'
import {type PlannedFile, type PlannedWrite, planPull, type PullPlan, type PullPlanInput} from './pull-plan.js'

// The apply side of every pull (see core/pull-plan.ts for the policy): reads what the plan needs,
// prints its notes, refuses, writes and removes. LoopressCommand lends it its flags and output.
export type PullApplyContext = Pick<CommandContext, 'log' | 'rootDir' | 'warn'> & {
  dryRun: boolean
  readonly envName: string
  // Whether the command prints JSON: the task list then renders nothing.
  jsonEnabled: () => boolean
  overwrite: boolean
  // The first pass of `lps pull` (LoopressCommand.checkPlans): plan, write and print nothing.
  planOnly: boolean
  // Stops the pull before its first write, see refuseOrGoOn.
  refuse: (message: string) => never
  yes: boolean
}

// What pullDirectory hands back to the command once it has written: the orphans to remove and
// the baseline to record (LoopressCommand's methods, so that a test can stand in for them).
export type DirectoryPullHooks = {
  commitLastSeen: (dir: string) => Promise<void>
  recordPullBaseline: (resource: string, keys: Set<string>, scope: string, seenOnly?: Set<string>) => void
  removeOrphanedFiles: (dir: string, orphans: string[], reason: string) => Promise<boolean>
}

export type DirectoryPullOptions<T> = {
  // Defaults to false (create only when there's something to write, acf/form's
  // behavior); snippet pull sets this to true, its directory is created unconditionally
  // even with nothing to pull.
  alwaysCreateDir?: boolean
  deferLastSeen?: boolean
  dryRunMessage: string
  // Files outside the item list, written with them (the menu locations).
  extraFiles?: () => Promise<PlannedFile[]>
  files: (item: T) => Array<{content: string | Uint8Array; path: string}> | Promise<Array<{content: string | Uint8Array; path: string}>>
  orphanReason: string
  // The orphan matcher, the keys the site holds and the resource whose last-seen record they
  // become. `scope`: the prefix of the recorded keys this pull covers (`<type>/` for ACF),
  // recorded keys carry it while the files are matched by the bare key.
  orphans: {keep: Set<string>; matcher: OrphanMatcher; resource: string; scope?: string}
  pulledMessage: string
  title: (item: T) => string
}

export type FilesPull = {
  files: PlannedFile[] | undefined
  // What the plan's notes call the orphans and unpushed entries ('local block'), 'local file'
  // by default.
  noun?: string
  only?: string[]
  // The tracked files (or folders) with their key, the keys the site holds and the resource
  // whose last-seen record decides which of them are orphans. Left out: no orphans.
  orphans?: {keep: Set<string>; keyed: Array<{file: string; key: string}>; resource: string}
  replace?: string[]
}

// Listr's default renderer wraps every label to the terminal width, so a terminal reporting no
// width (columns 0 or undefined, e.g. `script` without a size) renders one letter per line. The
// simple renderer prints plain lines and does not wrap.
export function listrRenderer(silent: boolean): 'default' | 'silent' | 'simple' {
  if (silent) return 'silent'
  return process.stdout.columns > 0 ? 'default' : 'simple'
}

// Shared shape of every resource's directory pull, plan then apply (see core/pull-plan.ts for
// the policy). The resource gives its items, the files each one becomes (path relative to `dir`
// and content) and its orphan matcher. `dryRunMessage` and `pulledMessage` are fully-formed by
// the caller (label pluralization varies per resource, e.g. ACF's `type` is a fixed category
// name, never pluralized), the "[dry-run] Would " prefix and the orphans notice are the only
// wording this function owns. Returns the orphans it removed (or would) and the ones it kept.
export async function pullDirectory<T>(
  ctx: DirectoryPullHooks & PullApplyContext,
  dir: string,
  items: T[],
  options: DirectoryPullOptions<T>,
): Promise<{kept: string[]; orphans: string[]}> {
  const {keep, matcher, resource, scope = ''} = options.orphans
  const rendered = ctx.dryRun
    ? undefined
    : await Promise.all(items.map(async (item) => (await options.files(item)).map(({content, path}) => ({content: typeof content === 'string' ? Buffer.from(content) : content, path}))))
  const extra = ctx.dryRun || options.extraFiles === undefined ? [] : await options.extraFiles()
  const plan = await planDirectoryPull(ctx, dir, {files: rendered && [...rendered.flat(), ...extra], keep, matcher, resource, scope})
  logPlanNotes(ctx, plan)

  if (ctx.dryRun) {
    ctx.log(`[dry-run] ${options.dryRunMessage}`)
    if (plan.orphans.length > 0) {
      ctx.log(`[dry-run] Would remove ${pluralize(plan.orphans.length, 'local file')} ${options.orphanReason}: ${plan.orphans.join(', ')}`)
    }

    return {kept: plan.kept, orphans: plan.orphans}
  }

  refuseOrGoOn(ctx, plan)
  if (ctx.planOnly) return {kept: plan.kept, orphans: plan.orphans}

  if (options.alwaysCreateDir === true || items.length > 0) await mkdir(dir, {recursive: true})
  const changed = new Map(plan.changes.map((change) => [change.path, change]))
  const write = async (path: string) => {
    const change = changed.get(path)
    if (change !== undefined) await writePlanned(dir, change)
  }

  await withoutSpinner(async () => {
    await new Listr(
      items.map((item, index) => ({
        // Typed by what it uses: the wrapper Listr passes depends on the renderer chosen at runtime.
        async task(_ctx: unknown, task: {output: string}) {
          await Promise.all((rendered?.[index] ?? []).map(async ({path}) => write(path)))
          task.output = `Pulled: ${options.title(item)}`
        },
        title: `Pull ${options.title(item)}`,
      })),
      {renderer: listrRenderer(ctx.jsonEnabled())},
    ).run()
  })

  await Promise.all(extra.map(async ({path}) => write(path)))
  await Promise.all(plan.removals.map(async (path) => rm(join(dir, path), {force: true})))
  const removed = await ctx.removeOrphanedFiles(dir, plan.orphans, options.orphanReason)
  ctx.recordPullBaseline(resource, plan.seenKeys, scope, removed ? undefined : plan.orphanKeys)
  if (options.deferLastSeen !== true) await ctx.commitLastSeen(dir)

  ctx.log(options.pulledMessage)
  return {kept: plan.kept, orphans: plan.orphans}
}

// The apply of a pull that writes a few named files rather than one per item of a list:
// composer.json, loopress.json, one Global Styles file, the tracked options. Same plan as
// pullDirectory, a sibling apply because these pulls print their own lines (most have no item
// list for pullDirectory's task per item) and remove their orphans themselves. Plans, refuses
// before any write, writes the changed files and the removals, returns the plan: the caller
// logs what it wrote, removes `plan.orphans` and records its baseline. `only`: the files under
// `dir` the pull is about (the project root holds far more than composer.json), every file
// under `dir` by default. `files` left out (a dry run): only the guarded files are listed.
// `replace`: folders replaced as a whole (a block): a file under one that `files` does not hold
// is removed. Files whose content is read on demand are fetched and written one at a time.
export async function pullFiles(ctx: PullApplyContext, dir: string, pull: FilesPull): Promise<PullPlan> {
  const plan = await planDirectoryPull(ctx, dir, {
    files: pull.files,
    scope: '',
    ...(pull.only && {only: pull.only}),
    ...(pull.replace && {replace: pull.replace}),
    ...(pull.orphans && {keep: pull.orphans.keep, keyed: pull.orphans.keyed, resource: pull.orphans.resource}),
  })
  logPlanNotes(ctx, plan, pull.noun)
  if (ctx.dryRun) return plan

  refuseOrGoOn(ctx, plan)
  if (ctx.planOnly) return plan

  // A replaced folder gets new files, never writes through a link that was there.
  const replaced = (path: string) => pull.replace?.some((folder) => path.startsWith(`${folder}/`)) === true
  await Promise.all(plan.changes.filter(({path}) => replaced(path)).map(async ({path}) => rm(join(dir, path), {force: true})))
  const deferred = plan.changes.filter((change) => 'read' in change)
  await Promise.all(plan.changes.filter((change) => !('read' in change)).map(async (change) => writePlanned(dir, change)))
  await pMap(deferred, async (change) => writePlanned(dir, change), {concurrency: 1})
  await Promise.all(plan.removals.map(async (path) => rm(join(dir, path), {force: true})))
  return plan
}

// A plan that would change protected files stops the pull before its first write.
export function refuseOrGoOn(ctx: Pick<PullApplyContext, 'refuse'>, plan: PullPlan): void {
  if (!plan.refused) return
  refusePull(plan.refused, ctx.refuse)
}

// Orphan cleanup shared by every pull command (see Push Deletion Rules in the product docs):
// in a TTY the list is shown and confirmed first (Enter accepts), --yes skips the prompt, and
// outside a TTY the files are removed with a warning, the behavior scripts relied on before
// the confirmation existed. Returns false when the removal was declined. An orphan can be a
// folder (`noun` 'local block'), removed with everything in it.
export async function removeOrphanedFiles(
  ctx: Pick<PullApplyContext, 'log' | 'planOnly' | 'warn' | 'yes'>,
  dir: string,
  orphans: string[],
  {noun = 'local file', reason}: {noun?: string | undefined; reason: string},
): Promise<boolean> {
  if (orphans.length === 0 || ctx.planOnly) return true

  const description = `${pluralize(orphans.length, noun)} ${reason}: ${orphans.join(', ')}`

  if (!ctx.yes && isInteractive()) {
    const isProceed = await confirm({default: true, message: `Remove ${description}?`})
    if (!isProceed) {
      ctx.log(`Kept ${description}`)
      return false
    }
  }

  await Promise.all(orphans.map((file) => rm(join(dir, file), {force: true, recursive: true})))

  // Non-interactive removals (no TTY, CI) keep the original warn so existing
  // scripts that parse stderr or check exit status are not broken. Confirmed
  // interactive removals are intentional, so log() is appropriate.
  if (ctx.yes || isInteractive()) {
    ctx.log(`Removed ${description}`)
  } else {
    ctx.warn(`Removed ${description}`)
  }

  return true
}

// What a plan says before it is applied: the local files kept as not on the site yet, the
// protected files of a dry run, and the orphans kept for their local changes.
function logPlanNotes(ctx: Pick<PullApplyContext, 'dryRun' | 'log'>, plan: PullPlan, noun = 'local file'): void {
  if (plan.unpushed.length > 0) {
    ctx.log(`Kept ${pluralize(plan.unpushed.length, noun)} not on the site yet: ${plan.unpushed.join(', ')}`)
  }

  const prefix = ctx.dryRun ? '[dry-run] Would keep' : 'Kept'
  const why = plan.guarded?.outsideGit === true ? 'not in a Git repository (or git is missing)' : 'uncommitted local changes'
  for (const path of plan.kept) ctx.log(`${prefix} ${path}: ${why}, run with --overwrite to remove it.`)
  if (!ctx.dryRun) return

  if (plan.guarded?.outsideGit === true) {
    ctx.log(`[dry-run] Not in a Git repository (or git is missing): ${pluralize(plan.guarded.names.length, 'existing file')} ${plan.guarded.names.join(', ')}. The pull is refused if it would change or delete them. Pass --overwrite to replace them.`)
  } else if (plan.guarded) {
    ctx.log(`[dry-run] ${pluralize(plan.guarded.names.length, 'file')} with uncommitted changes: ${plan.guarded.names.join(', ')}. The pull is refused if it would change them. Commit or stash them, or pass --overwrite.`)
  }
}

// Before a plan reads or writes anything: every file of a pull stays under its directory.
function assertFilesInside(dir: string, {files = [], only = []}: {files?: PlannedFile[] | undefined; only?: string[]}): void {
  for (const path of [...files.map((file) => file.path), ...only]) fileInside(dir, path)
}

// Reads what planPull needs for `dir`: its files, the orphan candidates, the last-seen keys and
// where Git stands (nothing is protected with --overwrite).
async function planDirectoryPull(
  ctx: Pick<PullApplyContext, 'envName' | 'overwrite' | 'rootDir'>,
  dir: string,
  // `only`: the files under `dir` the pull is about, the only ones protected. `keyed`: the orphan
  // candidates when the caller knows them (the tracked options), `matcher` finds them otherwise.
  pull: {files: PlannedFile[] | undefined; keep?: Set<string>; keyed?: Array<{file: string; key: string}>; matcher?: OrphanMatcher; only?: string[]; replace?: string[]; resource?: string; scope: string},
): Promise<PullPlan> {
  assertFilesInside(dir, pull)
  const base = resolve(dir)
  const relativeToDir = (file: string) => relative(base, file).split(sep).join('/')
  // Every file is listed (protection, orphans), only the ones the plan compares are read.
  const {only} = pull
  const listed = only === undefined
    ? (await listFiles([dir])).map((file) => relativeToDir(file))
    : (await Promise.all(only.map(async (path) => ((await readOptional(join(base, path))) === undefined ? [] : [path])))).flat()
  // A replaced folder: every file under it the pull does not write must go.
  const written = new Set((pull.files ?? []).map(({path}) => path))
  const stale = pull.files === undefined || pull.replace === undefined
    ? []
    : listed.filter((path) => !written.has(path) && pull.replace?.some((folder) => path.startsWith(`${folder}/`))).map((path): PlannedFile => ({content: null, path}))
  const files = pull.files && [...pull.files, ...stale]
  const onDisk = new Map<string, Uint8Array>()
  const onDiskSha256 = new Map<string, string>()
  await Promise.all((files ?? []).filter((file) => !('read' in file)).map(async ({path}) => {
    const content = await readOptional(join(base, path))
    if (content !== undefined) onDisk.set(path, content)
  }))
  // Hashed one at a time, never held: an app can ship hundreds of assets.
  await pMap((files ?? []).filter((file) => 'read' in file), async ({path}) => {
    const sha256 = await sha256Of(join(base, path))
    if (sha256 !== undefined) onDiskSha256.set(path, sha256)
  }, {concurrency: 1})
  const guardedPaths = only === undefined ? [dir] : only.map((path) => join(dir, path))
  const changes = ctx.overwrite ? {dirty: [], status: 'clean' as const} : findLocalChanges(guardedPaths)
  const git: PullPlanInput['git'] =
    changes.status === 'no-git'
      ? {names: new Map(listed.map((path) => [path, relative(process.cwd(), join(base, path))])), status: 'none'}
      : {dirty: await dirtyUnder(base, changes), status: 'repo'}
  const recorded = pull.resource === undefined ? new Set<string>() : ((await readLastSeen(resolve(process.cwd(), ctx.rootDir), pull.resource, ctx.envName))?.keys ?? new Set<string>())
  return planPull({
    git,
    keep: pull.keep ?? new Set(),
    keyed: pull.keyed ?? (pull.matcher ? await keyedFiles(dir, pull.matcher) : []),
    onDisk,
    onDiskSha256,
    overwrite: ctx.overwrite,
    scope: pull.scope,
    seen: recorded,
    ...(files && {files}),
  })
}

// The uncommitted files by path relative to `base`, with the name Git gives them. Git reports its
// root as a real path, `base` may not be (a symlinked directory, a Windows 8.3 short name): both
// are compared once resolved.
async function dirtyUnder(base: string, {dirty, root}: {dirty: string[]; root?: string}): Promise<Map<string, string>> {
  if (root === undefined || dirty.length === 0) return new Map()
  const realBase = await realpathThroughAncestor(base)
  const realRoot = await realpath(root).catch(() => root)
  return new Map(dirty.map((name) => [relative(realBase, resolve(realRoot, name)).split(sep).join('/'), name]))
}

// The refusal of a pull whose plan would change protected files (pullDirectory, pullFiles).
function refusePull({names, outsideGit}: {names: string[]; outsideGit: boolean}, error: (message: string) => never): never {
  if (outsideGit) {
    error(`Not in a Git repository (or git is missing), so nothing can bring back what a pull overwrites or deletes. Refusing to pull over ${pluralize(names.length, 'existing file')}: ${names.join(', ')}. Nothing was changed. Pass --overwrite to replace them (outside Git, every pull that brings a change needs it), or run \`git init\` to get an undo.`)
  }

  error(`Refusing to pull over ${pluralize(names.length, 'file')} with uncommitted changes: ${names.join(', ')}. Nothing was changed. Commit or stash them, or pass --overwrite to replace them.`)
}

// Writes one change of a plan: a path can hold '/' (a nested route, invoice-pdf/[order_id].php,
// an app asset), its parent directories are created.
async function writePlanned(dir: string, change: PlannedWrite): Promise<void> {
  const file = join(dir, change.path)
  const content = 'read' in change ? await change.read() : change.content
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content)
}

// The SHA-256 (hex) of a file, read alone. Undefined when there is no file.
async function sha256Of(file: string): Promise<string | undefined> {
  const content = await readOptional(file)
  return content === undefined ? undefined : createHash('sha256').update(content).digest('hex')
}

// The real path of `path`, or when it does not exist (its directory was deleted) of its nearest
// existing ancestor with the missing suffix appended: Git names files by real path.
async function realpathThroughAncestor(path: string): Promise<string> {
  const target = resolve(path)
  try {
    return await realpath(target)
  } catch {
    const parent = dirname(target)
    return parent === target ? target : join(await realpathThroughAncestor(parent), basename(target))
  }
}
