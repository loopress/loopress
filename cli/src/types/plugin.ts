import {z} from 'zod'

import {describeKeys} from '../utils/unknown-keys.js'

export type InstalledPlugin = {
  active: boolean
  file: string
  name: string
  slug: string
  version: string
}

// Shape of an item returned by WordPress core's native `wp/v2/plugins` REST endpoint.
export type WpNativePlugin = {
  name: string
  plugin: string
  plugin_uri: string
  status: 'active' | 'inactive' | 'network-active'
  version: string
}

// A bare version string means "installed and active"; the object form records a plugin that
// must stay installed but inactive.
// Strict: an unknown key is a typo (`activate` for `active`) that would otherwise be dropped.
export const PLUGIN_PIN = z.union([z.string(), z.strictObject({active: z.boolean().exactOptional(), version: z.string()})])

const PIN_KEYS = ['active', 'version']

// Why a loopress.json plugin pin is invalid, or undefined when it is fine.
export function pinProblem(slug: string, pin: unknown): string | undefined {
  if (PLUGIN_PIN.safeParse(pin).success) return undefined
  if (pin !== null && typeof pin === 'object' && !Array.isArray(pin)) {
    const unknown = Object.keys(pin).filter((key) => !PIN_KEYS.includes(key))
    if (unknown.length > 0) {
      return `plugin "${slug}" has unknown key(s) ${describeKeys(unknown, PIN_KEYS)}: a pin is a version string or {version, active}`
    }
  }

  return `plugin "${slug}" must map to a version string or {version, active}`
}

export type PluginPin = z.infer<typeof PLUGIN_PIN>

export type PluginManifest = Record<string, PluginPin>

export const pinVersion = (pin: PluginPin): string => (typeof pin === 'string' ? pin : pin.version)

// No pin at all (a slug loopress.json doesn't list) keeps the default: active.
export const pinActive = (pin: PluginPin | undefined): boolean => typeof pin === 'string' || pin?.active !== false

// The version-only view the Composer sync endpoint expects.
export const pinVersions = (manifest: PluginManifest): Record<string, string> =>
  Object.fromEntries(Object.entries(manifest).map(([slug, pin]) => [slug, pinVersion(pin)]))
