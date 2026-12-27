import {findPathOutside, outsideMessage} from './confine-paths.js'
import {consumeConfirmation, createConfirmation} from './confirm-tokens.js'
import {fingerprintPreview} from './preview-fingerprint.js'
import {LpsError, PartialPush, RunLpsOptions, runLps} from './run-lps.js'
import {createSnapshot, removeSnapshot, writeBack} from './snapshot.js'

export interface MutatingToolResult {
  confirmation?: string
  error?: LpsError
  expiresAt?: string
  dryRun?: unknown
  // The environment the change goes to, named or not by the call, and its site.
  environment?: string
  // Present when a push stopped partway: what reached the site, and the snapshot that undoes it.
  partialPush?: PartialPush
  result?: unknown
  status: 'applied' | 'dryRun' | 'error'
  url?: string
  // What the CLI warned about, in the dry run, the applied run or the failed one. Never part of the
  // confirmation's fingerprint.
  warnings?: string[]
  // Present only when files the command wrote could not be copied back to the project.
  writebackConflicts?: string[]
  writebackError?: string
  writebackSnapshot?: string
}

// Every mutating tool (anything that reaches a real WordPress site) follows the same two-call
// handshake: no confirmation -> a --dry-run preview plus a single-use token; confirmation -> the
// real run, using the args captured at preview time (not whatever the caller resends). Both
// calls run from a frozen copy of the working tree taken at preview time, so the bytes that
// get pushed cannot drift from what was previewed even if a file is swapped in between (F28).
// There is deliberately no parameter to skip straight to "applied" in one call, not even for
// production: the preview step is never bypassable at this layer because no tool schema exposes
// such a flag.
//
// F28 only freezes the local side. A command's own --dry-run can also read live remote state
// (rollback's outside change check does), and that can move between the preview call and the confirmed
// one. So the confirmed call re-runs the same --dry-run once more, from the same frozen local
// files, right before applying: if the command's own preview output hasn't changed, whatever it
// inspects on the remote side hasn't moved either, and applying is safe; if it has, the confirm
// is refused rather than silently overwriting whatever changed in between (see #232).
// The environment a call names: `--env <name>` (resource push/rm/rollback). Undefined when the call
// leaves it to the project's default.
function namedEnvironment(args: string[]): string | undefined {
  const envIndex = args.indexOf('--env')
  return envIndex === -1 ? undefined : args[envIndex + 1]
}

// Where a change goes, in the dry run and in the applied result: an agent that meant another
// environment sees it before confirming.
function targetOf({environment, url}: {environment: string; url?: string}): Pick<MutatingToolResult, 'environment' | 'url'> {
  return {environment, ...(url !== undefined && {url})}
}

function warningsOf({warnings}: {warnings?: string[]}): Pick<MutatingToolResult, 'warnings'> {
  return warnings ? {warnings} : {}
}

const PRODUCTION_BLOCKED: MutatingToolResult = {
  error: {
    message:
      'Refusing to change an environment of type "production" from the MCP server: there is no human confirmation on this path. ' +
      'Production is changed by a human in a terminal, who confirms it, or by a CI pipeline: it is not something to run on their behalf.',
    name: 'PRODUCTION_BLOCKED',
  },
  status: 'error',
}

// Production is what the environment's configured type says, never what it is called: ask the CLI
// (`lps status`) which environment this call would change and what type it has. Without `--env`,
// lps targets the project's default environment ("local", or its only one), which can be production:
// it is pinned as `--env <name>`, so the refusal also covers the implicit case (otherwise `--yes` on
// rm/rollback/prune would reach production unconfirmed) and the confirmed call hits the environment
// that was previewed, even if the configuration changes in between.
async function resolveTarget(
  args: string[],
  cwd?: string,
): Promise<{args: string[]; environment: string; isProduction: boolean; ok: true; url?: string} | {error: LpsError; ok: false}> {
  const named = namedEnvironment(args)
  // `| null`: the payload is parsed CLI output, not something TypeScript can vouch for.
  const status = await runLps<{environment?: string; environmentType?: string; note?: string; url?: string} | null>(
    named === undefined ? ['status'] : ['status', '--env', named],
    ...(cwd === undefined ? [] : [{cwd}]),
  )
  if (!status.ok) return status

  const {environment, environmentType, note, url} = status.data ?? {}
  if (!environment) {
    return {
      error: {
        message: `Could not tell which environment this would change${note ? ' (' + note + ')' : ''}. Pass env explicitly.`,
        name: 'UNRESOLVED_ENVIRONMENT',
      },
      ok: false,
    }
  }

  // Fail closed: an environment without a type might be production.
  if (!environmentType) {
    return {
      error: {
        message: `The environment "${environment}" has no type, so it can't be told apart from production. Run \`lps project config\` to set it.`,
        name: 'UNRESOLVED_ENVIRONMENT',
      },
      ok: false,
    }
  }

  const pinned = named === undefined ? [...args, '--env', environment] : args
  return {args: pinned, environment, isProduction: environmentType === 'production', ok: true, ...(url !== undefined && {url})}
}

export async function runMutatingTool(
  tool: string,
  args: string[],
  confirmation?: string,
  options?: RunLpsOptions,
): Promise<MutatingToolResult> {
  // Production (an environment of type "production") is CLI-only. The confirmation handshake
  // protects against drift, not against an autonomous or prompt-injected agent replaying its own token, and `--yes` (which resource
  // rm/rollback/prune pass) otherwise bypasses the CLI's production confirmation
  // entirely. Refuse any production-targeting mutation here so a human must run it via `lps`,
  // where the change is confirmed interactively. Non-production environments are unaffected.
  return confirmation ? applyConfirmed(tool, confirmation, options) : preview(tool, args, options)
}

async function preview(tool: string, args: string[], options?: RunLpsOptions): Promise<MutatingToolResult> {
  const target = await resolveTarget(args)
  if (!target.ok) return {error: target.error, status: 'error'}
  if (target.isProduction) return PRODUCTION_BLOCKED

  const outside = await findPathOutside(process.cwd(), args)
  if (outside) return {error: {message: outsideMessage(outside), name: 'PATH_OUTSIDE_WORKING_DIRECTORY'}, status: 'error'}

  const snapshotDir = await createSnapshot(process.cwd())

  // oclif expects the topic/command first; the flag has to come after it, not before.
  const dryRun = await runLps([...target.args, '--dry-run'], {...options, cwd: snapshotDir})
  if (!dryRun.ok) {
    removeSnapshot(snapshotDir)
    return {error: dryRun.error, status: 'error', ...warningsOf(dryRun)}
  }

  // The token stores the pinned args, so the confirmed call targets the previewed environment.
  const token = createConfirmation(tool, target.args, snapshotDir, fingerprintPreview(dryRun.data), target.url)
  return {
    confirmation: token.confirmation,
    expiresAt: token.expiresAt,
    ...targetOf(target),
    dryRun: dryRun.data,
    status: 'dryRun',
    ...warningsOf(dryRun),
  }
}

async function applyConfirmed(tool: string, confirmation: string, options?: RunLpsOptions): Promise<MutatingToolResult> {
  const consumed = consumeConfirmation(tool, confirmation)
  if (!consumed.ok) return {error: consumed.error, status: 'error'}

  const revalidation = await runLps([...consumed.args, '--dry-run'], {...options, cwd: consumed.snapshotDir})
  if (!revalidation.ok) {
    removeSnapshot(consumed.snapshotDir)
    return {error: revalidation.error, status: 'error', ...warningsOf(revalidation)}
  }

  if (fingerprintPreview(revalidation.data) !== consumed.previewFingerprint) {
    removeSnapshot(consumed.snapshotDir)
    return {
      error: {
        message:
          'The environment changed since this preview was generated, so this confirmation is stale. ' +
          'Call the tool again without a confirmation for a fresh preview.',
        name: 'STALE_PREVIEW',
      },
      status: 'error',
      ...warningsOf(revalidation),
    }
  }

  // The token keeps the arguments, not the environment type: resolve the target again so an
  // environment retyped to production since the preview is refused. From the snapshot, like the run:
  // a loopress.json edited since would name another project's site.
  const target = await resolveTarget(consumed.args, consumed.snapshotDir)
  if (!target.ok || target.isProduction) {
    removeSnapshot(consumed.snapshotDir)
    return target.ok ? PRODUCTION_BLOCKED : {error: target.error, status: 'error'}
  }

  if (target.url !== consumed.url) {
    removeSnapshot(consumed.snapshotDir)
    return {
      error: {
        message:
          `The environment "${target.environment}" no longer points at the site this preview named, so this confirmation is stale. ` +
          'Call the tool again without a confirmation for a fresh preview.',
        name: 'STALE_PREVIEW',
      },
      status: 'error',
    }
  }

  const result = await runLps(consumed.args, {...options, cwd: consumed.snapshotDir})
  // A run that fails partway may still have written to the site, and then saved its rollback
  // snapshot and baseline under .loopress/ in the copy: bring them back like on success, or the
  // items it did write could not be rolled back from the project.
  if (!result.ok) {
    return {
      error: result.error,
      ...(result.partialPush && {partialPush: result.partialPush}),
      status: 'error',
      ...warningsOf(result),
      ...(await copyBack(consumed.snapshotDir)),
    }
  }

  return {...targetOf(target), result: result.data, status: 'applied', ...warningsOf(result), ...(await copyBack(consumed.snapshotDir))}
}

// The command ran in a throwaway copy: bring back what it wrote (id sidecars, renames, .loopress/).
async function copyBack(snapshotDir: string): Promise<Partial<MutatingToolResult>> {
  try {
    const {conflicts} = await writeBack(snapshotDir)
    // Keep the snapshot on a conflict: it holds the output that did not reach the project.
    if (conflicts.length > 0) return {writebackConflicts: conflicts, writebackSnapshot: snapshotDir}
    removeSnapshot(snapshotDir)
    return {}
  } catch (error) {
    // Keep the snapshot when the copy back failed: it holds the output not yet in the project.
    return {writebackError: error instanceof Error ? error.message : String(error), writebackSnapshot: snapshotDir}
  }
}
