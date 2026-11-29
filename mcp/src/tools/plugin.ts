import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from '../lib/build-args.js'
import {runMutatingTool} from '../lib/mutating-tool.js'
import {confirmTokenFlag, envFlag, PREVIEW_SUFFIX, registerAddTool, registerRollbackTool} from '../lib/resource-tools.js'
import {runLps} from '../lib/run-lps.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

// `lps plugin push` runs Composer + WPackagist on the site, which can take minutes on a cold
// install (see cli's SYNC_TIMEOUT_MS).
const PLUGIN_PUSH_TIMEOUT_MS = 620_000

const forceFlag = z
  .boolean()
  .optional()
  .describe('Allow downgrades and let Loopress take over plugins installed outside it (replaces their files)')

const pruneFlag = z
  .boolean()
  .optional()
  .describe('Deactivate WordPress.org plugins that are active on the site but absent from loopress.json (or composer.json); others are skipped')

const activateFlag = z
  .boolean()
  .optional()
  .describe('composer.json projects only: activate every plugin it declares (by default they keep their current state)')

export function registerPluginTools(server: McpServer): void {
  registerAddTool(server, {
    exampleSlug: 'woocommerce',
    note: 'Also adds, as "latest", the plugins it requires (its Requires Plugins header) that loopress.json lacks, listed in `dependencies`, when WordPress.org is reachable (otherwise `dependencies` is empty). ',
    resource: 'plugin',
  })

  server.registerTool(
    'plugin_push',
    {
      description:
        'Install WordPress.org plugins on WordPress to match loopress.json (active state included), via Composer + WPackagist. ' +
        'With a composer.json, pushes that whole file instead and activates nothing unless `activate` is set.' +
        PREVIEW_SUFFIX,
      inputSchema: {activate: activateFlag, confirmToken: confirmTokenFlag, env: envFlag, force: forceFlag, prune: pruneFlag},
    },
    async ({activate, confirmToken, env, force, prune}) => {
      const args = buildArgs(['plugin', 'push'], {env})
      if (activate) args.push('--activate')
      if (force) args.push('--force')
      if (prune) args.push('--prune')
      return toCallToolResult(
        await runMutatingTool('plugin_push', args, confirmToken, {timeoutMs: PLUGIN_PUSH_TIMEOUT_MS}),
      )
    },
  )

  server.registerTool(
    'plugin_pull',
    {
      description:
        'Refresh the plugins this project already tracks from WordPress into loopress.json, pinned to their live versions ' +
        'with their active state. Other installed plugins are listed as `untracked` and left out unless named in `plugins`. ' +
        'With a composer.json, pins them there instead (constraints kept, plugins not on WordPress.org skipped).',
      inputSchema: {
        env: envFlag,
        plugins: z.array(z.string()).optional().describe('Installed plugin slugs to start tracking too'),
      },
    },
    async ({env, plugins}) => {
      const args = buildArgs(['plugin', 'pull'], {env})
      for (const slug of plugins ?? []) args.push('--plugin', slug)
      return toCallToolResult(unwrap(await runLps(args)))
    },
  )

  server.registerTool(
    'plugin_status',
    {
      description: 'Compare the plugins on WordPress against loopress.json and report drift (missing, wrong version, inactive, untracked).',
      inputSchema: {env: envFlag},
    },
    async ({env}) => toCallToolResult(unwrap(await runLps(buildArgs(['plugin', 'status'], {env})))),
  )

  server.registerTool(
    'plugin_audit',
    {
      description: 'Check the plugins in loopress.json for known vulnerabilities (wpvulnerability.net) and health issues.',
      inputSchema: {},
    },
    async () => toCallToolResult(unwrap(await runLps(['plugin', 'audit']))),
  )

  server.registerTool(
    'plugin_outdated',
    {
      description:
        'Compare the plugins in loopress.json to the latest WordPress.org versions: slug, current, latest and the jump (major, minor, patch). ' +
        'Plugins not on WordPress.org are listed as unknown. Reports an error status when something is behind.',
      inputSchema: {},
    },
    async () => toCallToolResult(unwrap(await runLps(['plugin', 'outdated']))),
  )

  server.registerTool(
    'plugin_update',
    {
      description:
        'Rewrite plugin versions in loopress.json to the latest WordPress.org releases (writes loopress.json only, no change to WordPress). ' +
        'Updates every plugin unless `slugs` names some; `cap` limits the jump to minor or patch releases. ' +
        'Returns `changes` (slug, from, to, jump) and `skipped`. Run plugin_push afterwards to install them on the site.',
      inputSchema: {
        cap: z.enum(['minor', 'patch']).optional().describe('"minor" stays on the current major, "patch" on the current minor'),
        slugs: z
          .array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'must be a WordPress.org slug'))
          .optional()
          .describe('Plugin slugs in loopress.json to update (default: all of them)'),
      },
    },
    async ({cap, slugs}) => {
      const args = ['plugin', 'update', ...(slugs ?? [])]
      if (cap) args.push(`--${cap}`)
      return toCallToolResult(unwrap(await runLps(args)))
    },
  )

  // Restores versions and active state, uninstalls what the push added: it runs Composer like the push.
  registerRollbackTool(server, {force: true, resource: 'plugin', timeoutMs: PLUGIN_PUSH_TIMEOUT_MS})
}
