import type {ResourceDescriptor} from '../descriptor.js'

// Pushed through the site's Composer, which needs the dependencies module of Loopress Full
// (adapters/wordpress/capabilities.ts). Neither is a directory (see ResourceDescriptor.directory).
export const PLUGIN = {
  availability: 'full',
  id: 'plugin',
  push: {commandId: 'plugin:push', label: 'plugins'},
} as const satisfies ResourceDescriptor

export const COMPOSER = {
  availability: 'full',
  id: 'composer',
  push: {commandId: 'composer:push', label: 'composer'},
} as const satisfies ResourceDescriptor
