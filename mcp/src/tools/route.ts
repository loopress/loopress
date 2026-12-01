import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'

import {registerResourceTools} from '../lib/resource-tools.js'

export function registerRouteTools(server: McpServer): void {
  registerResourceTools(server, {
    descriptions: {
      list: 'List REST route files currently on WordPress.',
      pull: 'Pull REST route files from WordPress into local files.',
      push: 'Push local REST route files to WordPress.',
      rm: 'Remove one REST route file from WordPress.',
    },
    pathNoun: 'route directory',
    resource: 'route',
    supportsPrune: true,
    supportsRm: true,
    supportsRollback: true,
  })
}
