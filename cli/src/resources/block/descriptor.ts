import type {ResourceDescriptor} from '../descriptor.js'

export const BLOCK = {
  availability: 'full',
  directory: {configKey: 'blockDir', default: 'blocks'},
  id: 'block',
  push: {commandId: 'block:push', label: 'dynamic blocks'},
} as const satisfies ResourceDescriptor
