import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from '../lib/build-args.js'
import {envFlag, skipUnsupportedFlag} from '../lib/resource-tools.js'
import {LpsError, runLps} from '../lib/run-lps.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

// Mirrors RESOURCES in cli/src/commands/diff.ts, checked by cli-parity.test.ts.
const RESOURCES = [
  'snippet',
  'form',
  'acf',
  'route',
  'hook',
  'block',
  'app',
  'template',
  'part',
  'css',
  'page',
  'menu',
  'cpt',
  'taxonomy',
  'meta',
  'role',
  'pattern',
  'option',
  'theme-style',
  'composer',
] as const

const resourceArray = z.array(z.enum(RESOURCES)).optional()

type DiffResult = {resources?: Record<string, {error?: string}>}

// `lps diff` exits non-zero when it could not compare a resource (site down, credentials refused),
// but its payload still says `drift: false`: without an error, an agent reads "nothing differs".
function withInconclusive(result: DiffResult | {error: LpsError}): object {
  if ('error' in result) return result
  const failed = Object.entries((result as DiffResult).resources ?? {}).filter(([, {error}]) => error !== undefined)
  if (failed.length === 0) return result
  const names = failed.map(([name]) => name).join(', ')
  return {
    ...result,
    error: {message: `Inconclusive, could not compare: ${names}. ${failed[0][1].error}`, name: 'INCONCLUSIVE_DIFF'},
  }
}

export function registerDiffTools(server: McpServer): void {
  server.registerTool(
    'diff',
    {
      description:
        'Show what differs between local tracked files and a WordPress environment, or between two environments. Covers snippets, forms, ACF, REST routes, hooks, dynamic blocks, apps, templates, template parts, pages, menus, custom post types, taxonomies, post meta, roles, block patterns, options, Global Styles and Composer. Plugins and themes have their own plugin_status / theme_status. A resource the site cannot hold (a missing plugin, a Full feature on Loopress Light) is skipped when the project does not use it; with `skipUnsupported`, also when it does (reported skipped with its reason, exit code unaffected).',
      inputSchema: {
        against: z
          .string()
          .optional()
          .describe('Compare the targeted environment against this second environment instead of against local files'),
        env: envFlag,
        only: resourceArray.describe('Only compare these resources'),
        skip: resourceArray.describe('Compare every resource except these'),
        skipUnsupported: skipUnsupportedFlag,
      },
    },
    async ({against, env, only, skip, skipUnsupported}) => {
      const args = buildArgs(['diff'], {env, repeatFlags: {only, skip}, skipUnsupported})
      if (against) args.push('--against', against)
      return toCallToolResult(withInconclusive(unwrap(await runLps<DiffResult>(args))))
    },
  )
}
