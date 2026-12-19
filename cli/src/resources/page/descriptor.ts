import type {ResourceDescriptor} from '../descriptor.js'

export const PAGE = {
  availability: 'full',
  directory: {configKey: 'pageDir', default: 'pages'},
  id: 'page',
  push: {commandId: 'page:push', label: 'pages'},
} as const satisfies ResourceDescriptor
