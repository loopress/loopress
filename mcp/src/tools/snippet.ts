import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'

import {registerResourceTools} from '../lib/resource-tools.js'

export function registerSnippetTools(server: McpServer): void {
  registerResourceTools(server, {
    descriptions: {
      list: 'List snippets currently on WordPress.',
      pull: 'Pull snippets from WordPress into local files.',
      push: 'Push local snippet files to WordPress (site snippets not present locally are kept and named, `prune` deletes them). Local snippet files created or updated remotely are renamed on disk to the `<id>-<slug>` convention.',
      rm: 'Remove one snippet from WordPress by id. Its local files are not touched.',
      rmTarget: 'The id of the snippet to remove (see snippet_list)',
    },
    pathNoun: 'snippets directory',
    resource: 'snippet',
    pruneOptIn: true,
    supportsPrune: true,
    supportsRm: true,
    supportsRollback: true,
  })
}
