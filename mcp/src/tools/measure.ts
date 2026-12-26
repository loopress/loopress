import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from '../lib/build-args.js'
import {envFlag} from '../lib/resource-tools.js'
import {runLps} from '../lib/run-lps.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

// 20 requests of up to 30 seconds each.
const TIMEOUT_MS = 620_000

export function registerMeasureTools(server: McpServer): void {
  server.registerTool(
    'measure',
    {
      description:
        'Time a REST route of the targeted WordPress environment now, with GET requests sent with the configured account (a visitor can get another or a cached answer): status, SQL queries, median and slowest time, and the time and queries of each piece of code Loopress runs. The first request is reported apart. To check a fix, call it before and after the push and compare the number of queries, which is steadier than times.',
      inputSchema: {
        count: z.number().int().min(1).max(20).optional().describe('Requests to send, 5 by default'),
        env: envFlag,
        route: z.string().startsWith('/').describe('Path under /wp-json, e.g. /loopress-api/v1/catalog, never a full URL'),
      },
    },
    async ({count, env, route}) => {
      const args = buildArgs(['measure', route], {env})
      if (count !== undefined) args.push('--count', String(count))
      const report = unwrap(await runLps(args, {timeoutMs: TIMEOUT_MS}))
      const result = toCallToolResult(report)
      // A batch stopped on a non-2xx answer: the report is kept, but it measured nothing.
      const stopped = (report as null | {ok?: boolean})?.ok === false
      return {...result, isError: result.isError || stopped}
    },
  )
}
