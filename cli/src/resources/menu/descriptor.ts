import type {ResourceDescriptor} from '../descriptor.js'

export const MENU = {
  availability: 'core',
  directory: {configKey: 'menuDir', default: 'menus'},
  id: 'menu',
  push: {commandId: 'menu:push', label: 'menus'},
} as const satisfies ResourceDescriptor
