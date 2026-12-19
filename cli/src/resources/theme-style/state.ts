import {basename} from 'node:path'

import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {readJson} from '../../adapters/state/json-state.js'
import {canonicalGlobalStyles, getActiveThemeGlobalStyles, globalStylesEndpoint, type GlobalStylesRecord, THEME_STYLES_FILE_SUFFIX} from './format.js'

function isEmptyCustomization(canonical: Record<string, unknown>): boolean {
  return Object.values(canonical).every((part) => typeof part === 'object' && part !== null && Object.keys(part).length === 0)
}

// Local files are named `<stylesheet>-global-styles.json`, keyed by stylesheet so a directory
// that has accumulated files from more than one previously-active theme still compares each one
// individually rather than colliding on a single key.
export const themeStylesStateProvider: ResourceStateProvider = {
  dirKind: 'theme-style',
  fileExtension: '.json',
  fileName: (stylesheet) => `${stylesheet}${THEME_STYLES_FILE_SUFFIX}`,
  async local(dir, onWarn) {
    const entries = await loadFiles<{stylesheet: string; value: Record<string, unknown>}>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse(raw, filePath) {
        const name = basename(filePath)
        const stylesheet = name.endsWith(THEME_STYLES_FILE_SUFFIX) ? name.slice(0, -THEME_STYLES_FILE_SUFFIX.length) : basename(filePath, '.json')
        return {stylesheet, value: readJson(raw)}
      },
    })

    const state: ResourceState = new Map()
    for (const {stylesheet, value} of entries) {
      const canonical = canonicalGlobalStyles(value)
      if (!isEmptyCustomization(canonical)) state.set(stylesheet, canonical)
    }

    return state
  },
  // Only the active theme's Global Styles are compared (see format.ts): a classic
  // active theme has no Styles screen at all, surfaced here as a normal provider error, the same
  // "inconclusive for this resource" treatment DiffCommand gives any other fetch failure.
  async remote(wp) {
    const {id, stylesheet} = await getActiveThemeGlobalStyles(wp)
    const item = await wp.get<GlobalStylesRecord>(globalStylesEndpoint(id))

    // A theme never customized in the Site Editor has no Global Styles to track: no entry, so the
    // diff of a project that tracks none is not "removed".
    const canonical = canonicalGlobalStyles(item)
    return isEmptyCustomization(canonical) ? new Map() : new Map([[stylesheet, canonical]])
  },
  resource: 'theme-style',
  title: 'Theme styles',
}
