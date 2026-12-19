import type {ResourceDescriptor} from '../descriptor.js'

// Backed by ACF or Secure Custom Fields, see `acf` in adapters/wordpress/capabilities.ts.
export const ACF = {
  availability: 'plugin',
  directory: {configKey: 'acfDir', default: 'acf'},
  id: 'acf',
  push: {commandId: 'acf:push', label: 'ACF'},
} as const satisfies ResourceDescriptor
