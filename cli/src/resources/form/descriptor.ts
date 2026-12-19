import type {ResourceDescriptor} from '../descriptor.js'

// Backed by WPForms, see `form` in lib/capabilities.ts.
export const FORM = {
  availability: 'plugin',
  directory: {configKey: 'formDir', default: 'forms'},
  id: 'form',
  push: {commandId: 'form:push', label: 'forms'},
} as const satisfies ResourceDescriptor
