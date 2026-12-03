import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {runMutatingTool} from '../lib/mutating-tool.js'
import {confirmationFlag, overwriteFlag, PREVIEW_SUFFIX, skipUnsupportedFlag} from '../lib/resource-tools.js'
import {toCallToolResult} from '../lib/tool-result.js'

// `lps promote` runs a full pull then a full push in sequence, so it needs the same generous
// ceiling as push/pull rather than the default single-command timeout.
const PROMOTE_TIMEOUT_MS = 600_000

export function registerPromoteTools(server: McpServer): void {
  server.registerTool(
    'promote',
    {
      description:
        'Pull every tracked resource from `from`, then push it to `to`, the equivalent of `lps promote`. Overwrites local tracked files with `from`\'s content in the process.' +
        PREVIEW_SUFFIX,
      inputSchema: {
        confirmation: confirmationFlag,
        from: z.string().describe('Environment to pull from'),
        overwrite: overwriteFlag,
        skipUnsupported: skipUnsupportedFlag,
        to: z.string().describe('Environment to push to'),
      },
    },
    async ({confirmation, from, overwrite, skipUnsupported, to}) =>
      // --yes: confirmPromotion refuses outside a TTY without it, which the MCP server always
      // is; the confirmation handshake is the actual approval gate, same as prune/rm elsewhere.
      toCallToolResult(
        await runMutatingTool('promote', ['promote', from, to, '--yes', ...(overwrite ? ['--overwrite'] : []), ...(skipUnsupported ? ['--skip-unsupported'] : [])], confirmation, {
          timeoutMs: PROMOTE_TIMEOUT_MS,
        }),
      ),
  )
}
