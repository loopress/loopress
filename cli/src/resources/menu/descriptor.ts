import {type ResourceDescriptor} from '../descriptor.js'
import {menuStateProvider} from './state.js'

export const MENU = {
  availability: 'core',
  directory: {configKey: 'menuDir', default: 'menus', kind: 'menu'},
  id: 'menu',
  push: {commandId: 'menu:push', label: 'menus'},
  state: menuStateProvider,
} as const satisfies ResourceDescriptor
