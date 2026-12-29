import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from '../lib/build-args.js'
import {runMutatingTool} from '../lib/mutating-tool.js'
import {CHANGES_SUFFIX, confirmationFlag, envFlag, overwriteFlag, PREVIEW_SUFFIX, pullOverwriteFlag, skipUnsupportedFlag, UNINSTALL_SUFFIX} from '../lib/resource-tools.js'
import {runPull} from '../lib/run-pull.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

// `lps push`/`lps pull` fan out to a dozen resource commands in sequence, each doing its own
// Listr run over many files, so the default runLps timeout is too tight for a real site.
const BULK_TIMEOUT_MS = 600_000

// Mirrors the PUSH_TARGETS ids in cli/src/commands/push.ts, in push order, checked by cli-parity.test.ts.
const PUSH_RESOURCES = [
  'plugin',
  'composer',
  'cpt',
  'taxonomy',
  'meta',
  'role',
  'acf',
  'route',
  'hook',
  'block',
  'form',
  'pattern',
  'template',
  'theme-style',
  'app',
  'page',
  'menu',
  'option',
  'snippet',
] as const

const pushResourceArray = z.array(z.enum(PUSH_RESOURCES)).optional()

export function registerBulkTools(server: McpServer): void {
  server.registerTool(
    'push',
    {
      description:
        'Push every local resource to WordPress in one run, the equivalent of `lps push`: plugins, composer dependencies, post types, taxonomies, post meta, roles, ACF, REST routes, hooks, dynamic blocks, forms, patterns, templates and parts, Global Styles, apps, pages, menus, options, and snippets. Global Styles, ACF, forms and snippets are skipped when the project does not use them (no Global Styles file, no directory), and Global Styles also on a classic theme. Templates and parts are skipped when the project has no template, part or CSS directory. On Loopress Light, what needs Full (plugins, composer, API routes, hooks, patterns, templates and parts, pages, snippets) is skipped when the project does not use it. When the project uses something the site cannot hold (no active plugin for it, or a Full feature on Light), the run refuses before pushing anything, unless `skipUnsupported` is set: those resources are then skipped and listed in a warning.' +
        PREVIEW_SUFFIX +
        UNINSTALL_SUFFIX +
        CHANGES_SUFFIX +
        ' Each step is under `results` with its own dry run in `result`. To undo a push, call the `_rollback` tool of each resource it changed.',
      inputSchema: {
        confirmation: confirmationFlag,
        env: envFlag,
        only: pushResourceArray.describe('Only push these resources (template covers templates, parts and CSS)'),
        overwrite: overwriteFlag,
        skip: pushResourceArray.describe('Push every resource except these'),
        skipUnsupported: skipUnsupportedFlag,
      },
    },
    async ({confirmation, env, only, overwrite, skip, skipUnsupported}) => {
      const args = [...buildArgs(['push'], {env, overwrite, repeatFlags: {only, skip}, skipUnsupported}), '--yes']
      return toCallToolResult(await runMutatingTool('push', args, confirmation, {timeoutMs: BULK_TIMEOUT_MS}))
    },
  )

  server.registerTool(
    'pull',
    {
      description:
        'Pull every tracked resource from WordPress into local files in one run, the equivalent of `lps pull`: composer dependencies, plugins, post types, taxonomies, post meta, roles, ACF, REST routes, hooks, forms, patterns, Global Styles, menus, options, and snippets. Global Styles only once the project tracks them, on a block theme. On Loopress Light, composer is always skipped, and the Full-only resources (REST routes, hooks, patterns, snippets) are skipped when the project has no directory for them and fail when it does, unless `skipUnsupported` is set: those are then skipped and listed in a warning.',
      inputSchema: {env: envFlag, overwrite: pullOverwriteFlag, skipUnsupported: skipUnsupportedFlag},
    },
    async ({env, overwrite, skipUnsupported}) =>
      toCallToolResult(unwrap(await runPull(buildArgs(['pull'], {env, overwrite, skipUnsupported}), {timeoutMs: BULK_TIMEOUT_MS}))),
  )
}
