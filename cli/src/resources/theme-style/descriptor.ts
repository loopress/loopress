import type {ResourceDescriptor} from '../descriptor.js'

// WordPress core, but only on a block theme: `theme:style:push` checks it itself (`theme-style`
// in adapters/wordpress/capabilities.ts), it is not one of `lps push`'s site steps.
export const THEME_STYLE = {
  availability: 'core',
  directory: {configKey: 'themeStyleDir', default: 'theme'},
  id: 'theme-style',
  push: {commandId: 'theme:style:push', label: 'Global Styles'},
} as const satisfies ResourceDescriptor
