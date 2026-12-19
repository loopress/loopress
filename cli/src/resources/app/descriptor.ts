import type {ResourceDescriptor} from '../descriptor.js'

export const APP = {
  availability: 'full',
  directory: {configKey: 'appDir', default: 'apps'},
  id: 'app',
  push: {commandId: 'app:push', label: 'apps'},
} as const satisfies ResourceDescriptor
