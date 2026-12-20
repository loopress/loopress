import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from '../lib/build-args.js'
import {runMutatingTool} from '../lib/mutating-tool.js'
import {CHANGES_SUFFIX, confirmationFlag, envFlag, overwriteFlag, PREVIEW_SUFFIX, pullOverwriteFlag, registerRollbackTool} from '../lib/resource-tools.js'
import {runPull} from '../lib/run-pull.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

const pathArg = z.string().optional().describe('Path to the theme styles directory (overrides project config)')

export function registerThemeStyleTools(server: McpServer): void {
  server.registerTool(
    'theme_style_push',
    {
      description:
        "Push the local Global Styles file to the active block theme's Site Editor > Styles on WordPress. Only supports block themes (Full Site Editing)." +
        PREVIEW_SUFFIX + CHANGES_SUFFIX,
      inputSchema: {confirmation: confirmationFlag, env: envFlag, overwrite: overwriteFlag, path: pathArg},
    },
    async ({confirmation, env, overwrite, path}) =>
      toCallToolResult(await runMutatingTool('theme_style_push', buildArgs(['theme', 'style', 'push'], {env, overwrite, path}), confirmation)),
  )

  server.registerTool(
    'theme_style_pull',
    {
      description:
        "Pull the active block theme's Global Styles customizations (Site Editor > Styles: colors, typography, spacing) from WordPress into a local file. Only supports block themes (Full Site Editing).",
      inputSchema: {env: envFlag, overwrite: pullOverwriteFlag, path: pathArg},
    },
    async ({env, overwrite, path}) => toCallToolResult(unwrap(await runPull(buildArgs(['theme', 'style', 'pull'], {env, overwrite, path})))),
  )

  registerRollbackTool(server, {pathNoun: 'theme styles directory', resource: 'theme style', toolName: 'theme_style'})
}
