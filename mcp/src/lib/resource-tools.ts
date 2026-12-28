import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from './build-args.js'
import {runMutatingTool} from './mutating-tool.js'
import {runLps} from './run-lps.js'
import {runPull} from './run-pull.js'
import {toCallToolResult, unwrap} from './tool-result.js'

// Identical wording in every resource tool file.
export const envFlag = z.string().optional().describe('Environment by name (default: "local", or the project\'s only environment)')
export const confirmationFlag = z
  .string()
  .optional()
  .describe('The confirmation a dry run of this same tool returned: single use, expires, refused if the environment changed since, to apply it for real')

// On every pull: it refuses to write over files with uncommitted changes (`lps <resource> pull --overwrite`).
export const pullOverwriteFlag = z
  .boolean()
  .optional()
  .describe('Pull even over files with uncommitted changes, which the pull otherwise refuses, naming them. Git cannot bring them back')

// On every push that checks for changes made on the site outside Loopress (`lps <resource> push --overwrite`).
export const overwriteFlag = z
  .boolean()
  .optional()
  .describe('Push even over changes made on the site outside Loopress since the last push, which the push otherwise refuses, naming them')

// On every rollback tool (`lps <resource> rollback --overwrite`).
export const rollbackOverwriteFlag = z
  .boolean()
  .optional()
  .describe('Roll back even over changes made outside Loopress since the push being undone, which the rollback otherwise refuses, naming them. It can delete or overwrite those changes')

// On the bulk tools (push, pull, diff): `--skip-unsupported`.
export const skipUnsupportedFlag = z
  .boolean()
  .optional()
  .describe("Skip the resources the project uses but the site can't hold (a missing plugin, a Full feature on Light) instead of failing: each is reported skipped with its reason, and a warning lists them")

// Every `*_push` tool's description ends with this two-call handshake note, verbatim.
// For the pushes that can uninstall. They pass --yes: the CLI's prompt has no terminal here, the
// preview and its confirmation are the approval.
export const UNINSTALL_SUFFIX =
  ' When the push uninstalls something, `removed` in the dry run lists it and `warnings` says so (for Composer: only the dropped requirements. Their dependencies can go too, and a changed version constraint can remove a dependency while `removed` is empty: tell the user when you show such a change): tell the user what will be uninstalled and get their agreement before you confirm, unless they asked for that removal.'
export const PREVIEW_SUFFIX =
  ' Without confirmation, returns a dry run and a confirmation instead of making any change; call again with that confirmation to apply it.'

// Added to the push tools whose dry run (the CLI's `--dry-run --json`) lists per-item `changes`.
export const CHANGES_SUFFIX =
  ' The dry run lists each item the push writes under `changes`, as created, changed or unchanged against the site, so tell the user from it what will change instead of asking them to check by hand.'

type ResourceToolsSpec = {
  // rmTarget: the rm tool's `slug` description, for a resource whose items aren't .php files.
  descriptions: {list: string; pull: string; push: string; rm?: string; rmTarget?: string}
  // Noun dropped into the path arg's description, e.g. 'forms directory'.
  pathNoun: string
  // CLI topic and tool-name prefix: 'form' -> `lps form pull` and the `form_pull` tool.
  resource: string
  // route and hooks only: `push` deletes server-side files with no local counterpart unless `--no-prune`.
  supportsPrune?: boolean
  // snippets: `push` is additive, `--prune` (the `prune` input) deletes what has no local file.
  pruneOptIn?: boolean
  // Every resource-state-backed resource (see cli's resource-state.ts) gets a `<resource>_rollback`
  // tool mirroring `lps <resource> rollback`; app/plugin/theme version/composer don't have one (no
  // `lps <resource> push` snapshot to roll back to).
  supportsRollback?: boolean
  // A `<resource>_rm` tool removes one file: api, hooks and the declared types (cpt, taxonomy,
  // meta, role, pattern). form, menu and snippet have none.
  supportsRm?: boolean
}

// Registers `<resource>_rollback`: restores the snapshot `<resource>_push` automatically saved
// right before an earlier real push, or (with `list`) just lists what's available. Shared by
// registerResourceTools below and by the resources that register their other tools directly
// (acf, option, theme style), since rollback's shape never varies with their extra flags.
// `resource` is the CLI topic, space-separated when nested (e.g. `theme style`).
export function registerRollbackTool(
  server: McpServer,
  {force, pathNoun, resource, timeoutMs, toolName = resource}: {force?: boolean; pathNoun?: string; resource: string; timeoutMs?: number; toolName?: string},
): void {
  // No pathNoun: the rollback reads no local directory (plugins, theme versions, Composer).
  const pathArg: z.ZodRawShape = pathNoun ? {path: z.string().optional().describe(`Path to the ${pathNoun} (overrides project config)`)} : {}
  // force: a rollback that reinstalls packages refuses a downgrade without it.
  const forceArg: z.ZodRawShape = force
    ? {force: z.boolean().optional().describe('Roll back even when it downgrades a package: a downgrade does not undo the database migrations the newer version ran')}
    : {}

  server.registerTool(
    `${toolName}_rollback`,
    {
      description:
        `Restore this resource to the snapshot automatically saved right before an earlier \`${toolName}_push\`, or before the bulk \`push\` or a removal wrote to it. ` +
        'Pass list: true to see available snapshots (their id, timestamp, and environment) instead of rolling back. ' +
        'Only safe when nothing else has changed the environment since that push: the dry run result includes a `drift` field (added/changed/removed) whenever it has, review it before confirming. ' +
        "If the environment changes again between the dry run and the confirmed call, the confirm is refused (a stale dry run error) instead of silently overwriting that later change; call again without confirmation for a fresh dry run." +
        PREVIEW_SUFFIX,
      inputSchema: {
        confirmation: confirmationFlag,
        env: envFlag,
        list: z.boolean().optional().describe('List available snapshots instead of rolling back'),
        overwrite: rollbackOverwriteFlag,
        ...pathArg,
        ...forceArg,
        to: z.string().optional().describe('Roll back to this snapshot id instead of the most recent one (see list: true)'),
      },
    },
    async ({confirmation, env, force: forced, list, overwrite, path, to}: {confirmation?: string; env?: string; force?: boolean; list?: boolean; overwrite?: boolean; path?: string; to?: string}) => {
      const args = buildArgs([...resource.split(' '), 'rollback'], {env, overwrite, path})
      if (forced) args.push('--force')

      if (list) {
        args.push('--list')
        return toCallToolResult(unwrap(await runLps(args)))
      }

      if (to) args.push('--to', to)
      // --yes only skips the prompts (the list of what a rollback deletes): the confirmation
      // handshake below is the actual approval gate, same reasoning as rm above. It no longer
      // overrides the outside change check, `overwrite` does.
      args.push('--yes')
      const result = timeoutMs === undefined
        ? await runMutatingTool(`${toolName}_rollback`, args, confirmation)
        : await runMutatingTool(`${toolName}_rollback`, args, confirmation, {timeoutMs})
      return toCallToolResult(result)
    },
  )
}

// Registers `<resource>_add`: pins a WordPress.org plugin or theme (the only two resources with
// one) into loopress.json, writing no change to WordPress itself. Shared by plugin.ts and
// theme.ts, whose add tools differ only in wording and the example slug.
export function registerAddTool(
  server: McpServer,
  {exampleSlug, note = '', resource}: {exampleSlug: string; note?: string; resource: string},
): void {
  server.registerTool(
    `${resource}_add`,
    {
      description:
        `Add a WordPress.org ${resource} to loopress.json, or change its pinned version (writes loopress.json only, no change to WordPress). ` +
        `${note}Run ${resource}_push afterwards to install it on the site.`,
      inputSchema: {
        // Leading character can't be "-": the slug is a positional CLI argument, never a flag.
        slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'must be a WordPress.org slug').describe(`${resource[0].toUpperCase()}${resource.slice(1)} slug on WordPress.org (e.g. "${exampleSlug}")`),
        version: z.string().optional().describe('Exact version to pin (e.g. "3.4.0"); omit for "latest"'),
      },
    },
    async ({slug, version}) => {
      const args = [resource, 'add', slug]
      if (version !== undefined) args.push('--version', version)
      return toCallToolResult(unwrap(await runLps(args)))
    },
  )
}

// Registers push/pull/list for a directory-backed resource whose tools differ only in wording
// (api, hook, form, menu, snippet and the declared types). push runs through the confirmation
// handshake; pull and list are plain reads; list takes no path. route and hook additionally get
// `prune` on push (supportsPrune), they and the declared types a `rm` tool (supportsRm). Resources with an extra flag (acf's `type`) register their tools directly instead.
export function registerResourceTools(
  server: McpServer,
  {descriptions, pathNoun, pruneOptIn, resource, supportsPrune, supportsRm, supportsRollback}: ResourceToolsSpec,
): void {
  const pathArg = z.string().optional().describe(`Path to the ${pathNoun} (overrides project config)`)

  if (supportsPrune) {
    server.registerTool(
      `${resource}_push`,
      {
        description: descriptions.push + PREVIEW_SUFFIX + CHANGES_SUFFIX,
        inputSchema: {
          confirmation: confirmationFlag,
          env: envFlag,
          ...(pruneOptIn
            ? {prune: z.boolean().optional().describe(`Delete site ${resource}s not present locally (by default they are kept)`)}
            : {noPrune: z.boolean().optional().describe(`Keep server-side ${resource} files not present locally (by default they are deleted)`)}),
          overwrite: overwriteFlag,
          path: pathArg,
        },
      },
      async ({confirmation, env, noPrune, overwrite, path, prune}: {confirmation?: string; env?: string; noPrune?: boolean; overwrite?: boolean; path?: string; prune?: boolean}) => {
        const args = buildArgs([resource, 'push'], {env, overwrite, path})
        // Production is refused upstream (CLI only), so no --yes is needed: other environments prune without a prompt.
        if (noPrune) args.push('--no-prune')
        if (prune) args.push('--prune')
        else if (pruneOptIn) args.push('--no-prune')
        return toCallToolResult(await runMutatingTool(`${resource}_push`, args, confirmation))
      },
    )
  } else {
    server.registerTool(
      `${resource}_push`,
      {
        description: descriptions.push + PREVIEW_SUFFIX + CHANGES_SUFFIX,
        inputSchema: {confirmation: confirmationFlag, env: envFlag, overwrite: overwriteFlag, path: pathArg},
      },
      async ({confirmation, env, overwrite, path}) =>
        toCallToolResult(
          await runMutatingTool(`${resource}_push`, buildArgs([resource, 'push'], {env, overwrite, path}), confirmation),
        ),
    )
  }

  server.registerTool(
    `${resource}_pull`,
    {description: descriptions.pull, inputSchema: {env: envFlag, overwrite: pullOverwriteFlag, path: pathArg}},
    async ({env, overwrite, path}) => toCallToolResult(unwrap(await runPull(buildArgs([resource, 'pull'], {env, overwrite, path})))),
  )

  server.registerTool(
    `${resource}_list`,
    {description: descriptions.list, inputSchema: {env: envFlag}},
    async ({env}) => toCallToolResult(unwrap(await runLps(buildArgs([resource, 'list'], {env})))),
  )

  if (supportsRm) {
    server.registerTool(
      `${resource}_rm`,
      {
        description: (descriptions.rm ?? `Remove one ${resource} file from WordPress.`) + PREVIEW_SUFFIX,
        inputSchema: {
          confirmation: confirmationFlag,
          env: envFlag,
          slug: z
            .string()
            .refine((value) => !value.startsWith('-'), 'must not start with "-"')
            .describe(descriptions.rmTarget ?? `The ${resource} file slug to remove, without the .php extension (e.g. "hello")`),
        },
      },
      async ({confirmation, env, slug}) => {
        // --yes: rm refuses in a non-TTY without it; the handshake is the approval gate.
        const args = [...buildArgs([resource, 'rm', slug], {env}), '--yes']
        return toCallToolResult(await runMutatingTool(`${resource}_rm`, args, confirmation))
      },
    )
  }

  if (supportsRollback) registerRollbackTool(server, {pathNoun, resource})
}
