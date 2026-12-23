import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from '../lib/build-args.js'
import {runMutatingTool} from '../lib/mutating-tool.js'
import {confirmationFlag, envFlag, PREVIEW_SUFFIX, pullOverwriteFlag, registerRollbackTool} from '../lib/resource-tools.js'
import {runLps} from '../lib/run-lps.js'
import {runPull} from '../lib/run-pull.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

const pathArg = z.string().optional().describe('Path to the apps directory (overrides project config)')
const nameArg = z.string().describe('App name (the apps/<name>/ directory)')
const optionalNameArg = z.string().optional().describe('Push only this app (defaults to every app in the directory)')
const noBuildFlag = z.boolean().optional().describe("Skip the app's package.json build script and push dist/ as is")

export function registerAppTools(server: McpServer): void {
  server.registerTool(
    'app_push',
    {
      description:
        "Build and push single-page app bundles (apps/<name>/dist/) to WordPress. When an app's package.json has a build script, it runs first (on the dry run too), unless noBuild is set. Without confirmation, returns a dry run and a confirmation instead of making any change; call again with that confirmation to apply it.",
      inputSchema: {confirmation: confirmationFlag, env: envFlag, name: optionalNameArg, noBuild: noBuildFlag},
    },
    async ({confirmation, env, name, noBuild}) => {
      const args = buildArgs(['app', 'push', ...(name ? [name] : [])], {env})
      if (noBuild) args.push('--no-build')
      return toCallToolResult(await runMutatingTool('app_push', args, confirmation))
    },
  )

  server.registerTool(
    'app_pull',
    {description: 'Pull single-page app bundles from WordPress into local files.', inputSchema: {env: envFlag, overwrite: pullOverwriteFlag, path: pathArg}},
    async ({env, overwrite, path}) => toCallToolResult(unwrap(await runPull(buildArgs(['app', 'pull'], {env, overwrite, path})))),
  )

  server.registerTool(
    'app_list',
    {description: 'List single-page apps currently deployed to WordPress.', inputSchema: {env: envFlag}},
    async ({env}) => toCallToolResult(unwrap(await runLps(buildArgs(['app', 'list'], {env})))),
  )

  server.registerTool(
    'app_rm',
    {
      description:
        'Remove a single-page app from WordPress: deletes its bundle from wp-content/loopress/apps/ and unregisters the shortcode. Local files are left untouched.' + PREVIEW_SUFFIX,
      inputSchema: {confirmation: confirmationFlag, env: envFlag, name: nameArg},
    },
    async ({confirmation, env, name}) =>
      toCallToolResult(await runMutatingTool('app_rm', buildArgs(['app', 'rm', name], {env}), confirmation)),
  )

  registerRollbackTool(server, {resource: 'app'})
}
