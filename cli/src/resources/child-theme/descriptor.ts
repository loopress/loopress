import type {ResourceDescriptor} from '../descriptor.js'

// The Loopress child theme: templates, parts and CSS, pushed and snapshotted together by
// `lps theme child push`, which needs the pages module of Loopress Full (adapters/wordpress/capabilities.ts).
export const TEMPLATE = {
  availability: 'full',
  directory: {configKey: 'templateDir', default: 'theme/templates'},
  id: 'template',
  push: {commandId: 'theme:child:push', label: 'templates and parts'},
} as const satisfies ResourceDescriptor

export const PART = {
  availability: 'full',
  directory: {configKey: 'partDir', default: 'theme/parts'},
  id: 'part',
} as const satisfies ResourceDescriptor

// Its block stylesheets live in a second directory, `blockCss` (adapters/files/resource-dirs.ts), which
// has no id of its own.
export const CSS = {
  availability: 'full',
  directory: {configKey: 'cssDir', default: 'theme/css'},
  id: 'css',
} as const satisfies ResourceDescriptor
