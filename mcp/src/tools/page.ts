import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

import {buildArgs} from '../lib/build-args.js'
import {runMutatingTool} from '../lib/mutating-tool.js'
import {CHANGES_SUFFIX, confirmationFlag, envFlag, overwriteFlag, PREVIEW_SUFFIX, registerRollbackTool} from '../lib/resource-tools.js'
import {runLps} from '../lib/run-lps.js'
import {toCallToolResult, unwrap} from '../lib/tool-result.js'

type HtmlResource = {
  // The CLI topic: templates live under `lps theme child`.
  command: string[]
  descriptions: {list: string; push: string}
  kind: 'page' | 'template'
  // Pages push one by slug; templates and parts always push whole (the child theme mirrors them).
  slugExample?: string
}

// Pages and block templates share one shape: flat folders of <slug>.html files.
const RESOURCES: HtmlResource[] = [
  {
    command: ['page'],
    descriptions: {
      list: 'List the pages Loopress manages on WordPress (slug, status, URL).',
      push: 'Push local static HTML pages (pages/<slug>.html) to WordPress, or only one when a slug is given. The `status` header (draft or publish, draft by default) is applied on every push.',
    },
    kind: 'page',
    slugExample: 'legal-notice',
  },
  {
    command: ['theme', 'child'],
    descriptions: {
      list: 'Show the Loopress child theme of the active block theme: whether it is active, its templates and parts, and those edited in the Site Editor.',
      push: 'Push local block templates (theme/templates/<slug>.html), template parts (theme/parts/<slug>.html) and the theme CSS (theme/css/style.css, theme/blocks/<namespace>/<block>.css) as the files of the child theme <parent>-loopress, mirroring them. The child is activated only when loopress.json sets "activateChildTheme": true, see theme_activate. ' +
        "Its dry run's `changes` is split into `templates`, `parts` and `css` (style.css bundles theme/css/, then one entry per theme/blocks/ file): `removed` is a file the child drops because the project no longer has it, `unknown` a CSS file the site's Loopress plugin is too old to report.",
    },
    kind: 'template',
  },
]

// Not registerResourceTools: no directory path argument, no pull yet. Their diff is the `diff` tool with `only: page` or `only: template`.
export function registerPageTools(server: McpServer): void {
  for (const {command, descriptions, kind, slugExample} of RESOURCES) {
    // Tool names follow the CLI topic: `lps theme child push` is `theme_child_push`.
    const name = command.join('_')
    server.registerTool(
      `${name}_push`,
      {
        description: descriptions.push + PREVIEW_SUFFIX + CHANGES_SUFFIX,
        inputSchema: {
          confirmation: confirmationFlag,
          env: envFlag,
          ...(slugExample === undefined
            ? {
                // Never a Site Editor edit: its database copy wins over the child theme's file.
                overwrite: overwriteFlag.describe(
                  'Push even over files of the child theme added, edited or deleted on the server since the last push, which the push otherwise refuses, naming them. The rollback snapshot keeps the added and edited ones',
                ),
              }
            : {
                overwrite: overwriteFlag.describe(
                  `${overwriteFlag.description}. Also takes over a page with the same slug that Loopress did not create, which the push otherwise refuses`,
                ),
                slug: z
                  .string()
                  // Same pattern as the CLI's file names, which also keeps it from reading as a flag.
                  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be lowercase letters and digits separated by single hyphens')
                  .optional()
                  .describe(`Push only this ${kind}, its file name without .html (e.g. "${slugExample}")`),
              }),
        },
      },
      async ({confirmation, env, overwrite, slug}: {confirmation?: string; env?: string; overwrite?: boolean; slug?: string}) =>
        toCallToolResult(
          await runMutatingTool(`${name}_push`, buildArgs(slug ? [...command, 'push', slug] : [...command, 'push'], {env, overwrite}), confirmation),
        ),
    )

    server.registerTool(
      `${name}_list`,
      {description: descriptions.list, inputSchema: {env: envFlag}},
      async ({env}) => toCallToolResult(unwrap(await runLps(buildArgs([...command, 'list'], {env})))),
    )
  }

  server.registerTool(
    'page_rm',
    {
      description:
        'Remove a page: moves it to the WordPress trash (never a permanent delete) and deletes its local pages/<slug>.html, after saving a snapshot that page_rollback restores. Warns when the front page, the posts page or a menu item points at it.' +
        PREVIEW_SUFFIX,
      inputSchema: {
        confirmation: confirmationFlag,
        env: envFlag,
        slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be lowercase letters and digits separated by single hyphens').describe('The page slug, its file name without .html (e.g. "legal-notice")'),
      },
    },
    // --yes: rm refuses in a non-TTY without it; the handshake is the approval gate.
    async ({confirmation, env, slug}: {confirmation?: string; env?: string; slug: string}) =>
      toCallToolResult(await runMutatingTool('page_rm', [...buildArgs(['page', 'rm', slug], {env}), '--yes'], confirmation)),
  )

  registerRollbackTool(server, {pathNoun: 'pages directory', resource: 'page'})
  // Mirrors the snapshot like the push: a template or part that push added is removed.
  registerRollbackTool(server, {pathNoun: 'templates directory', resource: 'theme child', toolName: 'theme_child'})
}
