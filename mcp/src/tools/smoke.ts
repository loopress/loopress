import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'

import {buildArgs} from '../lib/build-args.js'
import {envFlag} from '../lib/resource-tools.js'
import {runLps} from '../lib/run-lps.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

export function registerSmokeTools(server: McpServer): void {
  server.registerTool(
    'smoke',
    {
      description:
        'Request the home page and every Loopress page of the targeted WordPress environment (read only GETs) and fail on a 5xx, a WordPress critical error page or a hook runtime error. A 404 or 403 is not a failure.',
      inputSchema: {env: envFlag},
    },
    async ({env}) => toCallToolResult(unwrap(await runLps(buildArgs(['smoke'], {env})))),
  )
}
