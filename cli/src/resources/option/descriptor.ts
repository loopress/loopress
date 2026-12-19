import type {ResourceDescriptor} from '../descriptor.js'

export const OPTION = {
  availability: 'core',
  directory: {configKey: 'optionDir', default: 'options'},
  id: 'option',
  push: {commandId: 'option:push', label: 'options'},
} as const satisfies ResourceDescriptor
