import type {ResourceDescriptor} from '../descriptor.js'

// Backed by Code Snippets or WPCode, see `snippet` in lib/capabilities.ts.
export const SNIPPET = {
  availability: 'plugin',
  directory: {configKey: 'snippetDir', default: 'snippets'},
  id: 'snippet',
  push: {commandId: 'snippet:push', label: 'snippets'},
} as const satisfies ResourceDescriptor
