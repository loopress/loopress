import {confirm} from '@inquirer/prompts'
import {Args, type Config, Flags} from '@oclif/core'
import {createHash} from 'node:crypto'
import {join, relative, sep} from 'node:path'

import {apiNamespaceProblem, DEFAULT_API_NAMESPACE, localApiNamespace} from '../utils/api-namespace.js'
import {serializeLocalConfig, writeLocalConfig} from '../utils/loopress-config.js'
import {firstTopLevelSideEffect, startsWithStrictTypes} from '../utils/php-top-level.js'
import {pluralize} from '../utils/pluralize.js'
import {resolveResourceDir, RESOURCE_DIR_DEFAULTS, type ResourceDirKind} from '../utils/resource-dirs.js'
import {LoopressCommand} from './base.js'
import {type ResourceState} from './diff-state.js'
import {isExcluded} from './exclude.js'
import {basenameKey} from './find-orphaned-files.js'
import {guardProductionPush} from './guard-production-push.js'
import {securityHookWarnings} from './hook-warnings.js'
import {isInteractive} from './interactive.js'
import {loadFiles as loadDirectoryFiles} from './load-files.js'
import {errorMessage} from './narrow.js'
import {type PushChange, PushCommand} from './push-command.js'
import {getResourceStateProvider} from './resource-state.js'
import {type RollbackRestore} from './rollback-command.js'
import {isApplicative404} from './wp-client.js'

// api/ and hooks/ are the same thing from the CLI's point of view: a recursive directory of
// PHP files, one file per server-side unit (a REST route, a hook binding), pushed/pulled/
// listed verbatim. `lps <name> push`/`pull`/`list` differ only in wording and which endpoint
// they hit, so the whole body of each lives here as a factory, same shape as
// `resourceDiffCommand` in diff-command.ts.
export type PhpFilesResource = {
  // 'api' | 'hook': the `lps <cliName> …` verb, used to build the examples.
  cliName: string
  dirKind: ResourceDirKind
  // Exact wording of `lps <name> list`'s "nothing found" line ("No REST route files found").
  emptyListMessage: string
  endpoint: string
  // Client-side mirror of the server's own allowlist; a malformed name becomes an accurate
  // error without a round-trip that could only fail.
  filenamePattern: RegExp
  // The part after `Invalid filename "<name>": ` explaining the allowed shape.
  invalidFilenameHint: string
  // 'REST routes' | 'hooks': "Pushing <label> to", "Pulling <label> from", "All <label> pushed."
  label: string
  listDescription: string
  // Plural head noun for counts: 'route file' -> "3 route files".
  noun: string
  // Passed to removeOrphanedFiles: "<n> local file(s) <orphanReason>: …".
  orphanReason: string
  // 'API' | 'Hooks': "<pathLabel> path: <dir>".
  pathLabel: string
  // 'route directory' | 'hooks directory': the `[PATH]` arg description reads "Path to <pathNoun>".
  pathNoun: string
  pullDescription: string
  pushDescription: string
  rmDescription: string
  // Advice on a file's source, printed by a dry run (a real push prints what the site returns).
  sourceWarnings?: (filename: string, content: string) => string[]
  // api only: the REST namespace the routes register under lives in loopress.json (api.namespace),
  // pushed before the routes and written back by pull.
  syncsNamespace?: boolean
}

// The empty-dir guard fired. `lps push` tells it from a real failure: nothing was changed on the
// site, so the steps after it can still run.
export class PruneRefusedError extends Error {
  override name = 'PruneRefusedError'
}

export const API_NAMESPACE_ENDPOINT = 'loopress/v1/api-namespace'

type PhpFile = {
  content: string
  filename: string
}

// What the server returns from a list/pull: `content` is absent when the server declined to
// read the file back (e.g. it is over the size limit, LP-SEC-02), in which case `error` says
// why. `public` (api only) is true when the route declares `#[Permission(public: true)]`:
// it runs for anyone, with no authentication (F1). `revision` (#234) is a content hash of
// `content`, present on every entry but not read anywhere here: `push` computes its own
// expectedRevision by hashing `beforeState`'s already-fetched content the same way (see
// `expectedRevisionFor`), rather than depending on the server also echoing this field back
// through the list endpoint, so there is exactly one place that needs to reproduce the
// server's hash algorithm correctly. Kept in the type only so it is not a surprise field to
// whoever inspects the raw JSON. `runtimeError` (hooks only) is the last error one of the
// file's callbacks threw while running, as long as the file is still the version that threw it.
type RemotePhpFile = {
  content?: string
  error?: string
  filename: string
  public?: boolean
  revision?: string
  runtimeError?: RuntimeError
}

export type RuntimeError = {at: string; message: string; method: string; type: 'action' | 'cron' | 'filter'}

export function formatRuntimeError(error: RuntimeError): string {
  return `${error.method}() threw while running as ${error.type === 'action' ? 'an' : 'a'} ${error.type}, last at ${error.at}: ${error.message}`
}

type PushResult = {
  // Dry run only: each local file against the site's copy.
  changes?: PushChange[]
  pruned: string[]
  pushed: string[]
  status: 'dry-run' | 'success'
  // Hooks only: files with a restriction that a caught error would skip (see hook-warnings.ts).
  warnings?: string[]
}

// The `{routePath}/batch` endpoint's success shape (#236): every file that was staged and
// swapped in, plus the filenames actually pruned as part of that same swap.
type BatchPushResult = {
  files: Array<{filename: string; public?: boolean; syntax_check?: 'skipped'; warnings?: string[]}>
  pruned: string[]
}

type PullResult = {
  // Orphans left on disk for their uncommitted local changes.
  kept: string[]
  orphans: string[]
  pulled: string[]
  status: 'dry-run' | 'success'
}

type RmResult = {
  filename: string
  removed: boolean
  status: 'aborted' | 'dry-run' | 'success'
}

// Each factory hands back a concrete, `new`-able command class. Typing the return as the bare
// abstract base (`typeof PushCommand`) would make `new X(...)` a type error in the command
// tests; leaving it to infer the anonymous class trips TS4094 on the class's protected
// members. A construct signature onto a named instance type (with `run`'s real return) avoids
// both.
export type CommandClass<TInstance> = new (argv: string[], config: Config) => TInstance
export type PushFilesCommand = Omit<PushCommand, 'run'> & {run(): Promise<PushResult>}
export type PullFilesCommand = Omit<LoopressCommand, 'run'> & {run(): Promise<PullResult>}
export type ListFilesCommand = Omit<LoopressCommand, 'run'> & {run(): Promise<RemotePhpFile[]>}
export type RmFilesCommand = Omit<LoopressCommand, 'run'> & {run(): Promise<RmResult>}

// Mirrors wordpress-plugin FileWriter::DECLARE_PATTERN / withGuard(): the server rejects both
// an absent declare(strict_types=1); and one that appears more than once (it needs a single
// unambiguous insertion point for the ABSPATH guard). Matching "exactly once" here, not just
// presence, so a file that would still fail server-side doesn't falsely pass this check.
const DECLARE_PATTERN = /declare\s*\(\s*strict_types\s*=\s*1\s*\)\s*;/gu

// What push checks on a route or hook file before sending it (the server rejects the same):
// shared with `lps validate`. The server still runs what needs WordPress (PHP syntax, class-name
// collisions), so passing these doesn't guarantee the push.
// `filename`: the path under the resource dir, without `.php`.
export function phpFileProblems(spec: Pick<PhpFilesResource, 'filenamePattern' | 'invalidFilenameHint'>, filename: string, content: string): string[] {
  const problems: string[] = []
  if (!spec.filenamePattern.test(filename)) problems.push(`Invalid filename "${filename}": ${spec.invalidFilenameHint}`)

  const declareCount = content.match(DECLARE_PATTERN)?.length ?? 0
  if (declareCount !== 1) {
    const reason = declareCount === 0 ? 'is missing' : 'appears more than once'
    problems.push(`${filename}.php: "declare(strict_types=1);" ${reason}, it must appear exactly once as the first statement`)
  } else if (!startsWithStrictTypes(content)) {
    problems.push(`${filename}.php: "declare(strict_types=1);" must be the first statement, right after <?php (one in a comment doesn't count)`)
  }

  const sideEffect = firstTopLevelSideEffect(content)
  if (sideEffect?.toLowerCase() === 'function') {
    problems.push(`${filename}.php: a function outside the class: make it a method (static if needed)`)
  } else if (sideEffect !== null) {
    problems.push(
      `${filename}.php: code outside the class (${sideEffect}) would run at load time, move it into the class. ` +
        "Don't add an ABSPATH guard: the plugin adds one on push.",
    )
  }

  return problems
}

// A file's expected revision (#234), computed from `beforeState`: the remote listing already
// read by `captureBeforePushState` right before this push, for the rollback snapshot. Its value
// for a PHP file is exactly the file's own raw content string (see phpFilesProvider in
// resource-state.ts), the same string AbstractFilesController::push_file() hashes server-side to
// produce the `revision` it returns, so hashing it here the same way (sha256, hex) reproduces
// that server revision with no extra network round trip and no need for the server to echo a
// `revision` field back through the list endpoint for the CLI to consume. A filename absent from
// `beforeState` (a new file, or `beforeState` itself unavailable, e.g. a dry run or a failed
// remote read) has nothing to condition on: pushFile falls back to today's unconditional create.
// Checked as written: an explicit null must not fall back to the default.
function writtenNamespace(api: undefined | {namespace?: unknown}): unknown {
  const written = api ?? {}
  return 'namespace' in written ? written.namespace : DEFAULT_API_NAMESPACE
}

function expectedRevisionFor(beforeState: ResourceState | undefined, filename: string): string | undefined {
  const content = beforeState?.get(filename)
  return typeof content === 'string' ? createHash('sha256').update(content, 'utf8').digest('hex') : undefined
}

function pathArg(pathNoun: string) {
  return {path: Args.string({description: `Path to ${pathNoun} (overrides project config)`})}
}

// relative()'s separator is OS-specific ('\\' on Windows); the server only ever expects '/',
// same as any URL or import path.
async function loadPhpFiles(onSkip: (message: string) => void, dir: string): Promise<PhpFile[]> {
  return loadDirectoryFiles<PhpFile>(dir, {
    extension: '.php',
    onSkip,
    parse: (raw, filePath) => ({
      content: raw,
      filename: relative(dir, filePath).slice(0, -'.php'.length).split(sep).join('/'),
    }),
    recursive: true,
  })
}

export function resourcePushCommand(spec: PhpFilesResource): CommandClass<PushFilesCommand> {
  class ResourcePush extends PushCommand {
    static override args = pathArg(spec.pathNoun)
    static override description = spec.pushDescription
    static override enableJsonFlag = true
    static override examples = [
      `$ lps ${spec.cliName} push`,
      `$ lps ${spec.cliName} push ./${RESOURCE_DIR_DEFAULTS[spec.dirKind]}`,
      `$ lps ${spec.cliName} push --no-prune`,
    ]

    static override flags = {
      ...PushCommand.dryRunFlag,
      ...PushCommand.yesFlag,
      prune: Flags.boolean({
        allowNo: true,
        default: true,
        description: `Delete server-side ${spec.noun}s not present locally (default), --no-prune keeps them`,
      }),
    }

    async run(): Promise<PushResult> {
      const {args, flags} = await this.parse(ResourcePush)
      const {url} = this.siteConfig
      const path = resolveResourceDir(spec.dirKind, this.localConfig, args.path)

      if (spec.syncsNamespace) {
        // Before any write: a bad namespace stops the push with nothing changed on the site.
        const problem = apiNamespaceProblem(writtenNamespace(this.localConfig.api))
        if (problem) this.error(`loopress.json: ${problem}`)
      }

      this.log(`Pushing ${spec.label} to ${url}`)
      this.log(`${spec.pathLabel} path: ${path}`)

      const provider = getResourceStateProvider(spec.cliName)
      const beforeState = await this.captureBeforePushState(provider, path)

      const files = await this.loadFiles(path)
      this.log(`Found ${pluralize(files.length, spec.noun)} to push`)

      // Local, network-free checks only (filename shape, the declare(strict_types=1) guard):
      // catches a bad file before anything is staged on WordPress, same as before #236. The
      // actual write is no longer per-file here, it's the single atomic batch request below.
      await this.runPushTasks(
        files,
        (file) => file.filename,
        (file, task) => {
          this.validateFileLocally(file, task)
          return Promise.resolve()
        },
      )

      if (this.failedCount > 0) {
        this.error(`${pluralize(this.failedCount, spec.noun)} failed to push.`)
      }

      // Resolved before the batch request: which files to prune is a local decision (a GET plus
      // confirmation), but their removal itself happens inside the same atomic swap as the push
      // below, not as separate DELETE calls, so a mid-push failure can't remove server-side
      // files without also landing the new ones.
      const pruneList = flags.prune ? await this.resolvePruneList(new Set(files.map((file) => file.filename)), path, files.length === 0) : []

      // Routes register under the namespace, so it goes first.
      const previousNamespace = spec.syncsNamespace ? await this.pushNamespace() : undefined

      if (this.dryRun) {
        await this.writeAfterPushSnapshot(provider, path, beforeState)
        this.failOnLeftOutFiles()
        const warnings = this.warnAbout(files)
        return {
          changes: this.previewChanges,
          pruned: pruneList,
          pushed: files.map((file) => file.filename),
          status: 'dry-run',
          ...(warnings.length > 0 && {warnings}),
        }
      }

      const toPush = this.filesToWrite(files, beforeState, pruneList.length, previousNamespace !== undefined)

      let batch: {pruned: string[]; pushed: string[]; warnings: string[]}
      try {
        batch =
          toPush.length === 0 && pruneList.length === 0
            ? {pruned: [], pushed: [], warnings: []}
            : await this.pushBatch(toPush, pruneList, beforeState)
      } catch (error) {
        // The routes did not land: do not leave them under a namespace they were never pushed with.
        if (previousNamespace !== undefined) await this.restoreNamespace(previousNamespace)
        throw error
      }

      const {pruned, pushed, warnings} = batch

      const sent = new Set(toPush.map((file) => file.filename))
      const omitted = files.map((file) => file.filename).filter((filename) => !sent.has(filename))
      await this.snapshotUnlessIdle(toPush.length + pruneList.length, provider, path, beforeState, omitted)
      this.failOnLeftOutFiles()

      await this.recordSuccess()
      this.log(this.inSync ? `All ${spec.label} already up to date.` : `All ${spec.label} pushed.`)
      return {pruned, pushed, status: 'success', ...(warnings.length > 0 && {warnings})}
    }

    // Files the site already holds as they are here are left out of the batch (no rewrite, no
    // OPcache reset); a prune or a namespace change still counts as a write. Compared on the
    // content about to be sent, the site's being the raw file (phpFilesProvider).
    private filesToWrite(files: PhpFile[], site: ResourceState | undefined, pruned: number, namespaceChanged: boolean): PhpFile[] {
      const changed = files.filter((file) => site?.get(file.filename) !== file.content)
      const unchanged = files.length - changed.length
      if (unchanged > 0) this.log(`${spec.label}: ${unchanged} unchanged`)
      this.countPush(changed.length + pruned + (namespaceChanged ? 1 : 0), unchanged)
      return changed
    }

    private async loadFiles(path: string): Promise<PhpFile[]> {
      return loadPhpFiles((message) => { this.skipFile(message) }, path)
    }

    // One request stages every file and every pruned filename, then swaps them all into place
    // together (#236): a failure anywhere in the batch (a stale expectedRevision, a class
    // collision, a syntax error) leaves WordPress completely unchanged, not partially pushed.
    private async pushBatch(
      files: PhpFile[],
      pruneList: string[],
      beforeState: ResourceState | undefined,
    ): Promise<{pruned: string[]; pushed: string[]; warnings: string[]}> {
      const body = {
        files: files.map((file) => {
          const entry: Record<string, unknown> = {content: file.content, filename: file.filename}
          // `beforeState` was read once, at the start of this push run (see `expectedRevisionFor`
          // above): there is no per-file GET endpoint to re-read it right before this batch the
          // way `option push` does. Sent back as `expectedRevision`, WordPress still refuses the
          // whole batch (412) if something changed the file in between, instead of silently
          // overwriting it (#234); the vulnerable window is this run's own duration rather than a
          // single request's, wider than option's but still far smaller than not checking at all.
          const expectedRevision = expectedRevisionFor(beforeState, file.filename)
          if (expectedRevision !== undefined) entry.expectedRevision = expectedRevision
          return entry
        }),
        prune: pruneList,
      }

      let result: BatchPushResult
      try {
        result = await this.wp.post<BatchPushResult>(`${spec.endpoint}/batch`, body)
      } catch (error) {
        this.error(`Push failed, nothing was changed on ${this.siteConfig.url}: ${errorMessage(error)}`)
      }

      const warnings: string[] = []
      for (const file of result.files) {
        for (const warning of file.warnings ?? []) {
          this.warn(warning)
          warnings.push(warning)
        }

        this.log(
          file.syntax_check === 'skipped'
            ? `Pushed: ${file.filename} (syntax check skipped, unavailable on this host)`
            : `Pushed: ${file.filename}`,
        )
        if (file.public) {
          this.warn(
            `${file.filename}: PUBLIC route, no authentication required. Anyone on the internet can call it. See https://docs.loopress.dev/routes/routes/#authentication-and-permissions`,
          )
        }
      }

      for (const filename of result.pruned) this.log(`Pruned: ${filename}`)

      return {pruned: result.pruned, pushed: result.files.map((file) => file.filename), warnings}
    }

    // Returns the namespace to restore if the routes fail to push, undefined when nothing changed.
    private async pushNamespace(): Promise<string | undefined> {
      const wanted = localApiNamespace(this.localConfig)
      const {namespace: current} = await this.wp.get<{namespace: string}>(API_NAMESPACE_ENDPOINT)
      if (current === wanted) return undefined

      if (this.dryRun) {
        this.log(`Would change the API namespace from ${current} to ${wanted}: every route URL moves`)
        return undefined
      }

      await this.wp.put(API_NAMESPACE_ENDPOINT, {namespace: wanted})
      this.log(`API namespace changed from ${current} to ${wanted}`)
      return current
    }

    // Mirror of `pull`'s local orphan cleanup, aimed at the server: any file on WordPress with
    // no local counterpart is removed by default (api/ and hooks/ are owned by Loopress, the
    // repo is the reference), `--no-prune` opts out. Only production asks first: in a non-TTY
    // without `--yes` it refuses, a stray local path in CI must not silently wipe production
    // routes. Only decides *which* filenames to prune; pushBatch() is what actually removes
    // them, atomically alongside the push. A file excluded from this environment
    // (loopress.json) is left alone, never pruned.
    private async resolvePruneList(localFilenames: Set<string>, path: string, noLocalFile: boolean): Promise<string[]> {
      const remote = await this.wp.get<Array<{filename: string}>>(spec.endpoint)
      const orphans = remote.map((file) => file.filename).filter((name) => !localFilenames.has(name) && !isExcluded(join(path, `${name}.php`)))

      if (orphans.length === 0) return []

      // An empty local dir against an empty site is a no-op (checked above). Against a site that
      // holds files it is most likely a wrong path: refuse before anything is deleted.
      if (noLocalFile) {
        throw new PruneRefusedError(
          `Refusing to prune: ${path} is missing or holds no PHP file, so every ${spec.noun} on ${this.siteConfig.url} would be deleted. ` +
            `Check the path, or delete them on purpose with \`lps ${spec.cliName} rm\`, or pass --no-prune to \`lps ${spec.cliName} push\` (\`--skip ${spec.cliName}\` for \`lps push\`).`,
        )
      }

      const summary = `${pluralize(orphans.length, spec.noun)} on ${this.siteConfig.url} not present locally: ${orphans.join(', ')}`

      if (this.dryRun) {
        this.log(`[dry-run] Would prune ${summary}`)
        return orphans
      }

      if (!this.yes && this.siteConfig.type === 'production') {
        if (!isInteractive()) {
          const count = pluralize(orphans.length, `server-side ${spec.noun}`)
          this.error(`Pushing would prune ${count} but stdin is not a TTY. Re-run with --yes to confirm, or with --no-prune.`)
        }

        const ok = await confirm({default: false, message: `Prune ${summary}?`})
        if (!ok) {
          this.log('Kept the server-side files, nothing pruned.')
          return []
        }
      }

      return orphans
    }

    private async restoreNamespace(previous: string): Promise<void> {
      try {
        await this.wp.put(API_NAMESPACE_ENDPOINT, {namespace: previous})
        this.warn(`The routes were not pushed: API namespace restored to ${previous}`)
      } catch {
        this.warn(`The routes were not pushed and the API namespace could not be restored: it is still set by this push, run \`lps api push\` again or set it back to ${previous}`)
      }
    }

    // A push with nothing to send (no local file, nothing to prune) must not read the site again:
    // a concurrent edit would become a rollback target. An in-sync push only refreshes the baseline.
    private async snapshotUnlessIdle(writes: number, ...args: Parameters<typeof this.writeAfterPushSnapshot>): Promise<void> {
      if (writes > 0 || this.inSync) await this.writeAfterPushSnapshot(...args)
    }

    private validateFileLocally(file: PhpFile, task?: {output: string}): void {
      for (const message of phpFileProblems(spec, file.filename, file.content)) {
        this.reportTaskFailure(message, new Error(message), task)
      }

      if (task) task.output = `Validated: ${file.filename}`
    }

    private warnAbout(files: PhpFile[]): string[] {
      const warnings = files.flatMap((file) => spec.sourceWarnings?.(file.filename, file.content) ?? [])
      for (const warning of warnings) this.warn(warning)
      return warnings
    }
  }

  return ResourcePush
}

export function resourcePullCommand(spec: PhpFilesResource): CommandClass<PullFilesCommand> {
  class ResourcePull extends LoopressCommand {
    static override args = pathArg(spec.pathNoun)
    static override description = spec.pullDescription
    static override enableJsonFlag = true
    static override examples = [`$ lps ${spec.cliName} pull`, `$ lps ${spec.cliName} pull ./${RESOURCE_DIR_DEFAULTS[spec.dirKind]}`]
    static override flags = {...LoopressCommand.dryRunFlag, ...LoopressCommand.overwriteFlag, ...LoopressCommand.yesFlag}

    async run(): Promise<PullResult> {
      const {args} = await this.parse(ResourcePull)
      const {url} = this.siteConfig
      const path = resolveResourceDir(spec.dirKind, this.localConfig, args.path)

      this.log(`Pulling ${spec.label} from ${url}`)
      this.log(`${spec.pathLabel} path: ${path}`)

      const files = await this.wp.get<RemotePhpFile[]>(spec.endpoint)

      // A file the server would not read back (over the size limit, see LP-SEC-02) arrives
      // with no content: report it and leave any local copy untouched rather than overwriting
      // it with nothing.
      const unreadable = files.filter((file) => typeof file.content !== 'string')
      for (const file of unreadable) {
        this.warn(`Skipped ${file.filename}: ${file.error ?? 'the server did not return its content'}`)
      }

      const readable = files.filter((file): file is RemotePhpFile & {content: string} => typeof file.content === 'string')

      // A `<filename>.php` no longer present remotely was deleted on WordPress (push stays
      // additive-only, but pull already cleans up locally, same as `snippet pull`). The
      // unreadable ones still exist remotely, so keep them out of the orphan set.
      const pulled = readable.map((file) => file.filename)

      const {kept, orphans} = await this.pullDirectory(path, readable, {
        dryRunMessage: `Would pull ${pluralize(readable.length, spec.noun)} to ${path}`,
        // filename can contain '/' (a nested slug, e.g. content/filters or a path-param route
        // invoice-pdf/[order_id]): pullDirectory creates the parent directories.
        files: (file) => [{content: file.content, path: `${file.filename}.php`}],
        orphanReason: spec.orphanReason,
        orphans: {keep: new Set(files.map((file) => file.filename)), matcher: {extensions: ['.php'], key: basenameKey, recursive: true}, resource: spec.cliName},
        pulledMessage: `Pulled ${pluralize(readable.length, spec.noun)} to ${path}`,
        title: (file) => file.filename,
      })

      if (spec.syncsNamespace) await this.pullNamespace()

      if (this.dryRun) return {kept, orphans, pulled, status: 'dry-run'}

      return {kept, orphans, pulled, status: 'success'}
    }

    // The site's namespace goes into loopress.json (api.namespace), the one place it is changed.
    private async pullNamespace(): Promise<void> {
      const {namespace} = await this.wp.get<{namespace: string}>(API_NAMESPACE_ENDPOINT)
      // An answer that is not a namespace (an older plugin) leaves loopress.json alone.
      // Not planned: `lps pull`'s first pass leaves loopress.json alone.
      if (typeof namespace !== 'string' || namespace === localApiNamespace(this.localConfig)) return

      if (this.dryRun) {
        this.log(`[dry-run] Would set api.namespace to ${namespace} in loopress.json`)
        return
      }

      const config = {...this.localConfig, api: {...this.localConfig.api, namespace}}
      // Planned like any pull: an uncommitted loopress.json is refused without --overwrite. In the
      // write pass of `lps pull` the first pass already planned it.
      // A first pass that failed before planning it (the namespace read) planned nothing: plan here.
      if (!this.alreadyPlanned || !this.plannedInFirstPass('loopress.json')) {
        await this.pullFiles(process.cwd(), {files: [{content: serializeLocalConfig(config), path: 'loopress.json'}], only: ['loopress.json']})
        if (this.planOnly) {
          this.markPlannedInFirstPass('loopress.json')
          return
        }
      }

      await writeLocalConfig(config)
      this.log(`Set api.namespace to ${namespace} in loopress.json`)
    }
  }

  return ResourcePull
}

export function resourceListCommand(spec: PhpFilesResource): CommandClass<ListFilesCommand> {
  class ResourceList extends LoopressCommand {
    static override description = spec.listDescription
    static override enableJsonFlag = true
    static override examples = [`$ lps ${spec.cliName} list`]

    async run(): Promise<RemotePhpFile[]> {
      const files = await this.wp.get<RemotePhpFile[]>(spec.endpoint)

      if (files.length === 0) {
        this.log(spec.emptyListMessage)
        return files
      }

      this.log(`Found ${pluralize(files.length, spec.noun)}:`)
      this.log('')

      for (const file of files) {
        const badges = [file.public ? '[PUBLIC]' : '', file.error ? `(${file.error})` : ''].filter(Boolean).join('  ')
        this.log(badges ? `  ${file.filename}  ${badges}` : `  ${file.filename}`)
        if (file.runtimeError) this.log(`    ${formatRuntimeError(file.runtimeError)}`)
      }

      if (files.some((file) => file.public)) {
        this.log('')
        this.warn('[PUBLIC] routes run for anyone, with no authentication. Review them.')
      }

      return files
    }
  }

  return ResourceList
}

export function resourceRmCommand(spec: PhpFilesResource): CommandClass<RmFilesCommand> {
  class ResourceRm extends LoopressCommand {
    // `rm` is canonical everywhere, `remove` stays an alias for existing scripts.
    static override aliases = [`${spec.cliName}:remove`]
    static override args = {
      filename: Args.string({
        description: `The ${spec.noun} to remove, its slug without the .php extension (e.g. "hello" or "invoice-pdf/[order_id]")`,
        required: true,
      }),
    }

    static override description = spec.rmDescription
    static override enableJsonFlag = true
    static override examples = [`$ lps ${spec.cliName} rm hello`, `$ lps ${spec.cliName} remove hello --yes`]
    static override flags = {...LoopressCommand.dryRunFlag, ...LoopressCommand.yesFlag}

    async run(): Promise<RmResult> {
      const {args} = await this.parse(ResourceRm)
      const {filename} = args
      const {url} = this.siteConfig

      if (!spec.filenamePattern.test(filename)) {
        this.error(`Invalid filename "${filename}": ${spec.invalidFilenameHint}`)
      }

      if (this.dryRun) {
        this.log(`[dry-run] Would remove ${filename} from ${url}`)
        return {filename, removed: false, status: 'dry-run'}
      }

      await guardProductionPush({
        dryRun: this.dryRun,
        error: (message) => this.error(message),
        siteConfig: this.siteConfig,
        verb: 'Remove from',
        yes: this.yes,
      })

      if (!this.yes) {
        if (!isInteractive()) {
          this.error(`Removing ${filename} needs confirmation. Re-run with --yes.`)
        }

        const ok = await confirm({default: false, message: `Remove ${filename} from ${url}?`})
        if (!ok) {
          this.log('Aborted.')
          return {filename, removed: false, status: 'aborted'}
        }
      }

      await this.removeWithSnapshot({
        provider: getResourceStateProvider(spec.cliName),
        removed: `Removed ${filename} from ${url}`,
        remove: async () => {
          try {
            await this.wp.delete(`${spec.endpoint}?filename=${encodeURIComponent(filename)}`)
          } catch (error) {
            if (isApplicative404(error, 'File not found')) {
              this.error(`${filename} is not on ${url}.`)
            }

            throw error
          }

          return true
        },
      })

      return {filename, removed: true, status: 'success'}
    }
  }

  return ResourceRm
}

// `lps api rollback` / `lps hook rollback`: the push mirrors the repo, so the rollback writes back
// the snapshot's files that differ and deletes the ones the push added (`remove`), in the same
// batch request a push uses (all swapped in together, or none). The outside change check and the
// confirmation of the deletions already ran, so no revision is sent.
export function restorePhpFiles(spec: Pick<PhpFilesResource, 'endpoint'>): RollbackRestore {
  return async ({current, ids, log, remove = [], snapshot, wp}) => {
    const files = ids
      .filter((id) => current.get(id) !== snapshot.beforeState[id])
      .map((id) => ({content: String(snapshot.beforeState[id]), filename: id}))
    if (files.length === 0 && remove.length === 0) return

    await wp.post(`${spec.endpoint}/batch`, {files, prune: remove})
    for (const file of files) log(`Restored: ${file.filename}`)
    for (const filename of remove) log(`Deleted: ${filename}`)
  }
}

export const API_FILES_RESOURCE: PhpFilesResource = {
  cliName: 'route',
  dirKind: 'route',
  emptyListMessage: 'No REST route files found',
  endpoint: 'loopress/v1/api-files',
  // Mirrors ApiFilesController::isValidFilename(): kebab-case segments or a bracketed dynamic
  // segment like [order_id], joined by '/', and never a root "index" (api/index.php is
  // reserved; a nested orders/index.php is the /orders route).
  filenamePattern: /^(?!index$)(?:[a-z0-9-]+|\[[A-Za-z_]\w*\])(?:\/(?:[a-z0-9-]+|\[[A-Za-z_]\w*\]))*$/u,
  invalidFilenameHint:
    'each path segment must be lowercase letters, digits, and hyphens, or a bracketed dynamic segment like "[order_id]" (e.g. "invoice-pdf/[order_id].php"), and a root "index.php" is reserved: name the file, or nest it (orders/index.php is the /orders route)',
  label: 'REST routes',
  listDescription: 'List custom REST route files currently on WordPress',
  noun: 'route file',
  orphanReason: 'whose route no longer exists on WordPress',
  pathLabel: 'Routes',
  pathNoun: 'route directory',
  pullDescription: 'Pull custom REST route files, and their namespace, from WordPress into local files',
  pushDescription: 'Push local custom REST route files, and their namespace, to WordPress',
  rmDescription: 'Remove one REST route file from WordPress',
  syncsNamespace: true,
}

export const HOOK_FILES_RESOURCE: PhpFilesResource = {
  cliName: 'hook',
  dirKind: 'hook',
  emptyListMessage: 'No hook files found',
  endpoint: 'loopress/v1/hook-files',
  // Mirrors HookFilesController::isValidFilename(): kebab-case segments joined by '/', no
  // bracketed dynamic-segment alternative (a hook slug is never a URL path).
  filenamePattern: /^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/u,
  invalidFilenameHint:
    'each path segment must be lowercase letters, digits, and hyphens (e.g. "content-filters.php" or "content/filters.php")',
  label: 'hooks',
  listDescription: 'List hook files (actions, filters, cron) currently on WordPress',
  noun: 'hook file',
  orphanReason: 'no longer present on WordPress',
  pathLabel: 'Hooks',
  pathNoun: 'hooks directory',
  pullDescription: 'Pull hook files (actions, filters, cron) from WordPress into local files',
  pushDescription: 'Push local hook files (actions, filters, cron) to WordPress',
  rmDescription: 'Remove one hook file (action, filter, cron) from WordPress',
  sourceWarnings: securityHookWarnings,
}
