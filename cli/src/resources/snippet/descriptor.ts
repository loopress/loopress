import {type ResourceDescriptor} from '../descriptor.js'
import {snippetStateProvider} from './state.js'

// Backed by Code Snippets or WPCode, see `snippets` in lib/capabilities.ts.
export const SNIPPET = {
  availability: 'plugin',
  directory: {configKey: 'snippetDir', default: 'snippets', kind: 'snippets'},
  id: 'snippet',
  push: {commandId: 'snippet:push', label: 'snippets'},
  state: snippetStateProvider,
} as const satisfies ResourceDescriptor
