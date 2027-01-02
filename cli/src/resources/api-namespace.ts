import {warnOnce} from '../adapters/files/resource-dirs.js'

// The REST namespace REST routes register under: `route.namespace` in loopress.json
// (`api.namespace` is still read when it is absent, with a warning, to remove at 1.0).
// Mirrors the plugin's ApiNamespace (wordpress-plugin/src/Api/ApiNamespace.php), so a bad value
// is refused locally before anything is written to the site.
export const DEFAULT_API_NAMESPACE = 'loopress-api/v1'

// Reserved for Loopress's own management endpoints.
const RESERVED = 'loopress/v1'
const PATTERN = /^[a-z][a-z0-9-]*\/v\d+$/u
// WordPress core's own namespaces: a route there would replace a core endpoint (`wp/v2/posts`).
// The plugin also refuses a namespace another plugin registered, which only the site knows.
const CORE_PREFIXES = new Set(['oembed', 'wp', 'wp-site-health'])

// Returns why the value is refused, or undefined when it is fine.
export function apiNamespaceProblem(value: unknown, key = 'route.namespace'): string | undefined {
  if (typeof value !== 'string') return `"${key}" must be a string like "loopress-api/v1"`
  if (value === RESERVED) return `"${key}" cannot be "${RESERVED}": it is reserved for Loopress's own endpoints`
  if (!PATTERN.test(value)) return `"${key}" must look like "my-api/v1": lowercase letters, digits and hyphens, a slash, then v and a number`
  const [prefix = ''] = value.split('/', 1)
  if (CORE_PREFIXES.has(prefix)) return `"${key}" cannot start with "${prefix}/": it is WordPress core's, your routes would replace its endpoints`
  return undefined
}

type NamespaceConfig = {api?: {namespace?: unknown}; route?: {namespace?: unknown}}

// The namespace a route file registers under: a "search.v2" name replaces the version of the
// configured one. Mirrors the plugin's ApiDirectory::version() and ApiNamespace::forVersion().
export function fileNamespace(namespace: string, filename: string): string {
  const version = /\.v([1-9]\d*)$/u.exec(filename)?.[1]
  return version === undefined ? namespace : `${namespace.split('/', 1)[0]}/v${version}`
}

// What loopress.json sets for the namespace, or DEFAULT_API_NAMESPACE when it sets nothing.
// `api.namespace` was renamed `route.namespace`: still read when the new key is absent, with a warning.
export function writtenNamespace(config: NamespaceConfig): {key: string; value: unknown} {
  if (config.route && 'namespace' in config.route) return {key: 'route.namespace', value: config.route.namespace}
  if (config.api && 'namespace' in config.api) {
    warnOnce('"api.namespace" in loopress.json is now "route.namespace", rename it. "api.namespace" is still read for now.')
    return {key: 'api.namespace', value: config.api.namespace}
  }

  return {key: 'route.namespace', value: DEFAULT_API_NAMESPACE}
}

export function localApiNamespace(config: NamespaceConfig): string {
  const {value} = writtenNamespace(config)
  return typeof value === 'string' ? value : DEFAULT_API_NAMESPACE
}
