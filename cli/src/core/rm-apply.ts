import {confirm} from '@inquirer/prompts'
import {resolve} from 'node:path'

import type {CommandContext} from '../ports/command-context.js'
import type {EnvironmentConfig} from '../types/config.js'
import type {ResourceState} from './diff-state.js'
import type {ResourceStateProvider} from './resource-state.js'

import {resolveResourceDir} from '../adapters/files/resource-dirs.js'
import {isInteractive} from '../adapters/prompts/interactive.js'
import {sendSiteSnapshot,type SiteContext} from '../adapters/state/site-snapshots.js'
import {writeSnapshot} from '../adapters/state/snapshot-store.js'
import {errorMessage} from '../utils/narrow.js'
import {guardProductionPush} from './guard-production-push.js'
import {planRm} from './rm-plan.js'

// How an `rm` reads and removes its item (see removeWithSnapshot).
export type RemoveOptions = {
  // Removing what the site doesn't hold is not a failure (an option is only untracked).
  absentIsFine?: boolean
  command?: string
  // Whether the site holds the item, when the provider's state doesn't list every one `remove` takes.
  exists?: () => Promise<boolean>
  // The removed item's id in the provider's state.
  id: string
  payload?: (before: ResourceState) => Promise<Record<string, unknown> | undefined>
  provider: ResourceStateProvider
  read?: () => Promise<ResourceState>
  remove: () => Promise<boolean>
  // What to print once deleted, before the undo line.
  removed: string
}

export type RmContext = CommandContext & {
  dryRun: boolean
  // The `--env` the command ran with, for the undo line.
  requestedEnv: string | undefined
  siteConfig: EnvironmentConfig
  // Read only once something is removed: building it connects to the site.
  siteSnapshots: () => SiteContext
  yes: boolean
}

// The one apply of every `lps <resource> rm` (core/rm-plan.ts decides): a dry run logs `dryRun`
// and stops, otherwise the production guard runs, then the refusal (`refusal`, undefined when
// the resource removes with no prompt outside a TTY) or the confirmation (`question`), then the
// deletion, between the two reads of a rollback snapshot. A resource only says how to read and
// remove its item. `removed` in the result: whether `remove` deleted anything.
export async function applyRm(
  ctx: RmContext,
  item: RemoveOptions & {dryRun: string; question: string; refusal: string | undefined},
): Promise<{removed: boolean; status: 'aborted' | 'dry-run' | 'success'}> {
  const plan = planRm({dryRun: ctx.dryRun, interactive: isInteractive(), needsYes: item.refusal !== undefined, yes: ctx.yes})
  if (plan.action === 'dry-run') {
    if (!item.absentIsFine) await assertOnSite(ctx, item)
    ctx.log(item.dryRun)
    return {removed: false, status: 'dry-run'}
  }

  await guardProductionPush({
    dryRun: ctx.dryRun,
    error: ctx.error,
    siteConfig: ctx.siteConfig,
    verb: 'Remove from',
    yes: ctx.yes,
  })

  if (plan.action === 'refuse') ctx.error(String(item.refusal))

  if (plan.confirm && !(await confirm({default: false, message: item.question}))) {
    ctx.log('Aborted.')
    return {removed: false, status: 'aborted'}
  }

  return {removed: await removeWithSnapshot(ctx, item), status: 'success'}
}

// A dry run previews the real run, which fails on an item the site doesn't hold.
async function assertOnSite(ctx: RmContext, {exists, id, provider, read}: RemoveOptions): Promise<void> {
  const inState = async (): Promise<boolean> => {
    const dir = resolveResourceDir(provider.dirKind, ctx.localConfig)
    const state = await (read?.() ?? provider.remote(ctx.wp, ctx.warn, dir))
    return state.has(id)
  }

  let found: boolean
  try {
    found = await (exists ?? inState)()
  } catch (error) {
    ctx.error(`Could not read the state of ${ctx.siteConfig.url}: ${errorMessage(error)}`)
  }

  if (!found) ctx.error(`${id} is not on ${ctx.siteConfig.url}.`)
}

// Runs the deletion of an `rm` command (`remove`, which returns whether it deleted anything)
// between two reads of the site's state, and saves them as a rollback snapshot, the same store
// a push writes to: `lps <command> rollback` then puts the deleted objects back. The state is
// read before anything is deleted, and the read failing stops the `rm` (rule: nothing is
// deleted that cannot be undone). `read` overrides the provider's own read for a resource whose
// read does not cover the object (an untracked option). `payload` is extra snapshot data a
// custom restore needs (an app's files). Prints the undo line after a deletion.
export async function removeWithSnapshot(ctx: RmContext, options: RemoveOptions): Promise<boolean> {
  const {provider} = options
  const command = options.command ?? provider.resource
  const dir = resolveResourceDir(provider.dirKind, ctx.localConfig)
  const read = options.read ?? (async () => provider.remote(ctx.wp, ctx.warn, dir))

  let beforeState: ResourceState
  let payload: Record<string, unknown> | undefined
  try {
    beforeState = await read()
    payload = await options.payload?.(beforeState)
  } catch (error) {
    ctx.error(`Could not read the state of ${ctx.siteConfig.url}, so no snapshot can be saved and nothing was removed: ${errorMessage(error)}`)
  }

  if (!(await options.remove())) return false
  ctx.log(options.removed)

  // The deletion is done: a failed second read must not cost the snapshot. The state read before,
  // without the removed item, stands in for it: with the item, the next push would take the
  // deletion for one made outside Loopress.
  let afterState: ResourceState = new Map([...beforeState].filter(([id]) => id !== options.id))
  try {
    afterState = await read()
  } catch (error) {
    ctx.warn(`Could not read the state of ${ctx.siteConfig.url} after the removal: ${errorMessage(error)}`)
  }

  try {
    const snapshot = {afterState, beforeState, ...(payload && {payload}), resource: provider.resource}
    await writeSnapshot({...snapshot, environment: ctx.siteConfig.name, rootDir: resolve(process.cwd(), ctx.rootDir)})
    await sendSiteSnapshot(ctx.siteSnapshots(), snapshot)
  } catch (error) {
    ctx.warn(`Could not save a rollback snapshot after this removal: ${errorMessage(error)}`)
    return true
  }

  const env = ctx.requestedEnv ? ` --env ${ctx.requestedEnv}` : ''
  ctx.log(`Undo with \`lps ${command} rollback${env}\`.`)
  return true
}
