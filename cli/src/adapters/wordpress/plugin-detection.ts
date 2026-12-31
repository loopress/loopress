import type {WpNativePlugin} from '../../types/plugin.js'
import type {WpClient} from './wp-client.js'

export type LoopressPlugins = {
  full: boolean
  // Undefined when Loopress Light is not installed. `file` is its `wp/v2/plugins/<file>` id.
  light?: undefined | {active: boolean; file: string}
}

/**
 * Checks `wp/v2/plugins` directly rather than through `parseInstalledPlugins`
 * (`src/resources/dependencies/plugins.ts`), which deliberately filters Loopress's own plugin slugs out of its
 * result so `plugin push` never tries to manage itself. This is the one place that needs to
 * see Loopress itself.
 */
export async function detectLoopressPlugins(wp: WpClient): Promise<LoopressPlugins> {
  const plugins = await wp.get<WpNativePlugin[]>('wp/v2/plugins')
  const full = plugins.some((plugin) => plugin.plugin.startsWith('loopress-full/') && plugin.status === 'active')
  const light = plugins.find((plugin) => plugin.plugin.startsWith('loopress-light/'))
  return {full, light: light && {active: light.status === 'active', file: light.plugin}}
}
