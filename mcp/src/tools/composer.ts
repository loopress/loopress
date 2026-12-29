import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from '../lib/build-args.js'
import {runMutatingTool} from '../lib/mutating-tool.js'
import {confirmationFlag, envFlag, PREVIEW_SUFFIX, pullOverwriteFlag, registerRollbackTool, UNINSTALL_SUFFIX} from '../lib/resource-tools.js'
import {runPull} from '../lib/run-pull.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

const forceFlag = z.boolean().optional().describe('Allow downgrades and take over plugins/themes installed outside Loopress')

// The server-side Composer run triggered by `lps composer push` can legitimately run for
// minutes (see cli's own SYNC_TIMEOUT_MS in resources/dependencies/sync.ts); the default runLps timeout
// would kill it long before that ceiling is reached.
const COMPOSER_PUSH_TIMEOUT_MS = 620_000

export function registerComposerTools(server: McpServer): void {
  server.registerTool(
    'composer_push',
    {
      description:
        'Push the PHP libraries of composer.json to WordPress and run Composer to resolve and install them. Plugins and themes are declared in loopress.json.' +
        PREVIEW_SUFFIX +
        UNINSTALL_SUFFIX,
      inputSchema: {confirmation: confirmationFlag, env: envFlag, force: forceFlag},
    },
    async ({confirmation, env, force}) => {
      const args = buildArgs(['composer', 'push'], {env})
      if (force) args.push('--force')
      args.push('--yes')
      return toCallToolResult(
        await runMutatingTool('composer_push', args, confirmation, {timeoutMs: COMPOSER_PUSH_TIMEOUT_MS}),
      )
    },
  )

  server.registerTool(
    'composer_pull',
    {description: 'Pull composer.json and composer.lock from WordPress into local files.', inputSchema: {env: envFlag, overwrite: pullOverwriteFlag}},
    async ({env, overwrite}) => toCallToolResult(unwrap(await runPull(buildArgs(['composer', 'pull'], {env, overwrite})))),
  )

  registerRollbackTool(server, {force: true, resource: 'composer', timeoutMs: COMPOSER_PUSH_TIMEOUT_MS})
}
