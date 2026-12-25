import {basename} from 'node:path'
import {z} from 'zod'

import type {ResourceDirKind} from '../adapters/files/resource-dirs.js'

import {parseHtmlHeader, titleFromSlug} from '../adapters/files/html-files.js'
import {CPT, META, PATTERN, ROLE, TAXONOMY} from '../resources/declared-type/descriptor.js'

// A WordPress object type declared as one file per item: post types (`lps cpt`, cpt/), taxonomies
// (`lps taxonomy`, taxonomies/), post meta keys (`lps meta`, meta/) and roles (`lps role`, roles/)
// as JSON, block patterns (`lps pattern`, patterns/) as HTML. A JSON file is the plain arguments
// of its `register_*()` call, named after the slug, never repeated inside. Mirrors
// the plugin's AbstractDeclaredTypeService and its subclasses, which stay the authority.
export type DeclaredTypeSpec = {
  // Arguments WordPress uses as arrays without checking first (a fatal error on every request
  // otherwise), with the other values each accepts.
  arrayArgs: Record<string, unknown[]>
  // Checks specific to one kind, after the shared ones: throws with the problem.
  checkArgs?: (args: DeclaredArgs, slug: string) => void
  // `lps <cliName>`, also the resource-state provider and snapshot name.
  cliName: 'cpt' | 'meta' | 'pattern' | 'role' | 'taxonomy'
  // Arguments WordPress calls or instantiates: a file is data, never code.
  codeArgs: string[]
  // The default directory name (loopress.json can override it), for messages.
  dir: string
  dirKind: ResourceDirKind
  endpoint: string
  // How a file maps to the arguments when it isn't the JSON arguments themselves (patterns: HTML
  // with a header). `parse` throws with the problem.
  file?: {
    extension: string
    format(args: DeclaredArgs): string
    parse(slug: string, raw: string): DeclaredArgs
  }
  // What the item is for the user, singular and lowercase ("post type").
  noun: string
  plural: string
  registeredEndpoint: string
  // What `register_*()` the file feeds, for messages.
  registerFunction: string
  // Slugs WordPress keeps for itself, with any `wp_` one: a copy of the plugin's reservedSlugs(),
  // compared with it by a test.
  reservedSlugs: string[]
  slugMaxLength: number
  // Arguments that make WordPress create terms (content), which Loopress doesn't sync.
  termArgs: string[]
  // The heading of its `lps diff` section.
  title: string
}

export const CPT_SPEC: DeclaredTypeSpec = {
  arrayArgs: {capabilities: [], labels: [], rewrite: [true, false], supports: [false], taxonomies: [], template: []},
  cliName: CPT.id,
  codeArgs: ['register_meta_box_cb', 'rest_controller_class', 'autosave_rest_controller_class', 'revisions_rest_controller_class'],
  dir: CPT.directory.default,
  dirKind: CPT.id,
  endpoint: 'loopress/v1/post-types',
  noun: 'post type',
  plural: 'post types',
  registeredEndpoint: 'loopress/v1/registered-post-types',
  registerFunction: 'register_post_type()',
  reservedSlugs: [
    'post', 'page', 'attachment', 'revision', 'nav_menu_item', 'custom_css', 'customize_changeset',
    'oembed_cache', 'user_request', 'action', 'author', 'order', 'theme',
  ],
  slugMaxLength: 20,
  termArgs: [],
  title: 'Post types',
}

// `object_type` is the one key that isn't a register_taxonomy() argument: its second parameter,
// the post types the taxonomy attaches to. Kept in the same file, split off by the plugin.
export const TAXONOMY_SPEC: DeclaredTypeSpec = {
  arrayArgs: {capabilities: [], labels: [], object_type: [], rewrite: [true, false]},
  cliName: TAXONOMY.id,
  codeArgs: ['meta_box_cb', 'meta_box_sanitize_cb', 'update_count_callback', 'rest_controller_class'],
  dir: TAXONOMY.directory.default,
  dirKind: TAXONOMY.id,
  endpoint: 'loopress/v1/taxonomies',
  noun: 'taxonomy',
  plural: 'taxonomies',
  registeredEndpoint: 'loopress/v1/registered-taxonomies',
  registerFunction: 'register_taxonomy()',
  reservedSlugs: [
    'category', 'post_tag', 'nav_menu', 'link_category', 'post_format',
    'attachment', 'author', 'cat', 'day', 'feed', 'hour', 'm', 'minute', 'monthnum', 'name', 'order',
    'orderby', 'p', 'page', 'paged', 'post', 'post_type', 's', 'search', 'second', 'status', 'tag',
    'taxonomy', 'term', 'theme', 'type', 'w', 'year',
  ],
  slugMaxLength: 32,
  // register_taxonomy() creates the default term when it doesn't exist yet.
  termArgs: ['default_term'],
  title: 'Taxonomies',
}

const JSON_OBJECT = z.record(z.string(), z.unknown())
const isObject = (value: unknown): value is Record<string, unknown> => JSON_OBJECT.safeParse(value).success

// register_post_meta()'s `type` values, each with the schema its `default` must pass.
const META_TYPES: Record<string, z.ZodType> = {
  array: z.array(z.unknown()),
  boolean: z.boolean(),
  integer: z.int(),
  number: z.number(),
  object: JSON_OBJECT,
  string: z.string(),
}

function checkMetaRest(key: string, type: string, rest: unknown): void {
  if (typeof rest !== 'boolean' && !isObject(rest)) throw new Error(`"${key}": "show_in_rest" must be true, false or an object`)

  // WordPress calls it with each value on every REST read (WP_REST_Meta_Fields).
  if (isObject(rest) && Object.hasOwn(rest, 'prepare_callback')) {
    throw new Error(`"${key}": "show_in_rest.prepare_callback" runs PHP code, use a hook instead of a file for it`)
  }

  // WordPress silently leaves an array or object key out of REST without a schema.
  if (rest !== false && (type === 'array' || type === 'object') && !(isObject(rest) && isObject(rest.schema))) {
    throw new Error(`"${key}": a ${type} exposed in REST needs "show_in_rest": { "schema": {...} }`)
  }
}

function checkMetaKey(key: string, meta: unknown): void {
  if (!/^[\w-]{1,255}$/u.test(key)) throw new Error(`"${key}" is not a valid meta key: 1 to 255 letters, digits, "_" or "-"`)
  if (!isObject(meta)) throw new Error(`"${key}" must be a JSON object of register_post_meta() arguments`)

  const code = ['sanitize_callback', 'auth_callback'].find((name) => Object.hasOwn(meta, name))
  if (code) throw new Error(`"${key}": "${code}" runs PHP code, use a hook instead of a file for it`)

  const {type} = meta
  const schema = typeof type === 'string' && Object.hasOwn(META_TYPES, type) ? META_TYPES[type] : undefined
  if (typeof type !== 'string' || !schema) {
    throw new Error(`"${key}": "type" must be one of ${Object.keys(META_TYPES).join(', ')}`)
  }

  if (Object.hasOwn(meta, 'single') && typeof meta.single !== 'boolean') throw new Error(`"${key}": "single" must be true or false`)
  checkMetaRest(key, type, Object.hasOwn(meta, 'show_in_rest') ? meta.show_in_rest : false)
  if (Object.hasOwn(meta, 'default') && !schema.safeParse(meta.default).success) throw new Error(`"${key}": "default" must be a ${type}`)
}

// Same checks as the plugin's PostMetaService::assertArgs(): the file is `key => register_post_meta()
// arguments`, so the code and type checks are one level deeper than for post types.
function checkMetaArgs(args: DeclaredArgs): void {
  for (const [key, meta] of Object.entries(args)) checkMetaKey(key, meta)
}

// The file name is the post type (`post` and `page` included), the keys are meta keys. Only the
// keys are declared, never their values.
export const META_SPEC: DeclaredTypeSpec = {
  arrayArgs: {},
  checkArgs: checkMetaArgs,
  cliName: META.id,
  codeArgs: [],
  dir: META.directory.default,
  dirKind: META.id,
  endpoint: 'loopress/v1/post-meta',
  noun: 'post meta',
  plural: 'post meta',
  registeredEndpoint: 'loopress/v1/registered-post-meta',
  registerFunction: 'register_post_meta()',
  reservedSlugs: [],
  slugMaxLength: 20,
  termArgs: [],
  title: 'Post meta',
}

const BUILT_IN_ROLES = new Set(['administrator', 'author', 'contributor', 'editor', 'subscriber'])

// Same checks as the plugin's RoleService::assertArgs(). A built-in role file is only
// `{"grant": [...]}`, any other role is `{"name": ..., "capabilities": {...}}`.
function checkRoleArgs(args: DeclaredArgs, slug: string): void {
  if (BUILT_IN_ROLES.has(slug)) {
    const extra = Object.keys(args).find((key) => key !== 'grant')
    if (extra !== undefined) throw new Error(`"${extra}" is not allowed on a built-in role, only "grant" is: Loopress adds capabilities to ${slug}, it never replaces them`)
    if (!z.array(z.string().min(1)).safeParse(args.grant).success) {
      throw new Error('"grant" must be a list of capability names')
    }

    return
  }

  if (Object.hasOwn(args, 'grant')) throw new Error(`"grant" only works on a built-in role (${[...BUILT_IN_ROLES].join(', ')})`)
  if (typeof args.name !== 'string' || args.name.trim() === '') throw new Error('"name" must be a non-empty string')

  const capabilities = args.capabilities ?? {}
  if (!z.record(z.string(), z.boolean()).safeParse(capabilities).success) {
    throw new Error('"capabilities" must map each capability name to true or false')
  }
}

// `{"name": ..., "capabilities": {cap: bool}}`, added in memory on every request, never written
// to the roles option. A built-in role only takes `{"grant": [...]}`, extra capabilities in memory.
export const ROLE_SPEC: DeclaredTypeSpec = {
  arrayArgs: {capabilities: [], grant: []},
  checkArgs: checkRoleArgs,
  cliName: ROLE.id,
  codeArgs: [],
  dir: ROLE.directory.default,
  dirKind: ROLE.id,
  endpoint: 'loopress/v1/roles',
  noun: 'role',
  plural: 'roles',
  registeredEndpoint: 'loopress/v1/registered-roles',
  registerFunction: 'add_role()',
  // A built-in role takes `grant`, which checkRoleArgs() checks.
  reservedSlugs: [],
  slugMaxLength: 50,
  termArgs: [],
  title: 'Roles',
}

// Header key => register_block_pattern() property, and how its text is read.
const PATTERN_HEADER = {
  'block-types': {key: 'blockTypes', type: 'list'},
  categories: {key: 'categories', type: 'list'},
  description: {key: 'description', type: 'text'},
  inserter: {key: 'inserter', type: 'boolean'},
  keywords: {key: 'keywords', type: 'list'},
  'post-types': {key: 'postTypes', type: 'list'},
  'template-types': {key: 'templateTypes', type: 'list'},
  title: {key: 'title', type: 'text'},
  'viewport-width': {key: 'viewportWidth', type: 'integer'},
} as const

// Typed lookups by header name: a plain object index needs `keyof typeof` on a string.
const PATTERN_HEADER_BY_NAME = new Map(Object.entries(PATTERN_HEADER))

function readPatternValue(header: string, type: string, value: string): unknown {
  if (type === 'list') return value.split(',').map((item) => item.trim()).filter(Boolean)
  if (type === 'boolean') {
    if (value !== 'true' && value !== 'false') throw new Error(`"${header}" must be "true" or "false", got "${value}"`)
    return value === 'true'
  }

  if (type === 'integer') {
    if (!/^\d+$/u.test(value)) throw new Error(`"${header}" must be a whole number, got "${value}"`)
    return Number(value)
  }

  return value
}

// A pattern file is its block markup, opened by the same `key: value` comment header as a page.
export function parsePatternFile(slug: string, raw: string): DeclaredArgs {
  const {body, meta} = parseHtmlHeader(raw, Object.keys(PATTERN_HEADER))
  const args: DeclaredArgs = {title: titleFromSlug(slug)}
  for (const [header, value] of Object.entries(meta)) {
    // parseHtmlHeader already refuses any other header name.
    const spec = PATTERN_HEADER_BY_NAME.get(header)
    if (spec) args[spec.key] = readPatternValue(header, spec.type, value)
  }

  args.content = body
  return args
}

export function formatPatternFile(args: DeclaredArgs): string {
  const lines = Object.entries(PATTERN_HEADER)
    .filter(([, {key}]) => args[key] !== undefined)
    .map(([header, {key}]) => `${header}: ${Array.isArray(args[key]) ? args[key].join(', ') : String(args[key])}`)

  return `<!--\n${lines.join('\n')}\n-->\n${typeof args.content === 'string' ? args.content : ''}`
}

function checkPatternArgs(args: DeclaredArgs): void {
  if (typeof args.title !== 'string' || args.title.trim() === '') throw new Error('"title" must be a non-empty string')
}

// Registered as `loopress/<slug>`, referenced with `<!-- wp:pattern {"slug":"loopress/<slug>"} /-->`.
export const PATTERN_SPEC: DeclaredTypeSpec = {
  arrayArgs: {blockTypes: [], categories: [], keywords: [], postTypes: [], templateTypes: []},
  checkArgs: checkPatternArgs,
  cliName: PATTERN.id,
  codeArgs: ['filePath'],
  dir: PATTERN.directory.default,
  dirKind: PATTERN.id,
  endpoint: 'loopress/v1/patterns',
  file: {extension: '.html', format: formatPatternFile, parse: parsePatternFile},
  noun: 'pattern',
  plural: 'patterns',
  registeredEndpoint: 'loopress/v1/registered-patterns',
  registerFunction: 'register_block_pattern()',
  reservedSlugs: [],
  slugMaxLength: 100,
  termArgs: [],
  title: 'Patterns',
}

export function fileExtension(spec: DeclaredTypeSpec): string {
  return spec.file?.extension ?? '.json'
}

export function parseDeclaredFile(spec: DeclaredTypeSpec, filePath: string, raw: string): {args: DeclaredArgs; slug: string} {
  const slug = basename(filePath, fileExtension(spec))
  return {args: spec.file ? spec.file.parse(slug, raw) : parseDeclaredArgs(raw), slug}
}

export function formatDeclaredFile(spec: DeclaredTypeSpec, args: DeclaredArgs): string {
  return spec.file ? spec.file.format(args) : JSON.stringify(args, null, 2) + '\n'
}

export function itemEndpoint(spec: DeclaredTypeSpec, slug: string): string {
  return `${spec.endpoint}/${encodeURIComponent(slug)}`
}

export type DeclaredArgs = Record<string, unknown>

export type RemoteDeclaredType = {
  args: DeclaredArgs
  // Opaque hash of `args`, only compared for equality (push's conditional write, #234).
  revision: string
  slug: string
}

export type RegisteredItem = {
  conflict: boolean
  // Published posts for a post type, terms for a taxonomy, users for a role, 0 for a pattern.
  count: number
  // Built-in roles only: the capabilities Loopress grants.
  grants?: string[]
  label: string
  managed: boolean
  // Taxonomies only: the post types it attaches to.
  objectTypes?: string[]
  slug: string
  source: 'acf' | 'cptui' | 'loopress' | 'other' | 'wordpress'
}

export function parseDeclaredArgs(raw: string): DeclaredArgs {
  const result = JSON_OBJECT.safeParse(JSON.parse(raw))
  if (!result.success) throw new Error('not a JSON object of arguments')

  return result.data
}

// `lps validate`'s check of one file: the file name is a valid slug, array arguments are arrays,
// and no argument is code.
export function declaredFileChecker(spec: DeclaredTypeSpec): (raw: string, filePath: string) => void {
  const slugPattern = new RegExp(`^[a-z0-9_-]{1,${spec.slugMaxLength}}$`, 'u')

  return (raw, filePath) => {
    const slug = basename(filePath, fileExtension(spec))
    if (!slugPattern.test(slug)) {
      throw new Error(`"${slug}" is not a valid ${spec.noun} slug: 1 to ${spec.slugMaxLength} lowercase letters, digits, "_" or "-"`)
    }

    if (spec.reservedSlugs.includes(slug) || slug.startsWith('wp_')) {
      throw new Error(`the ${spec.noun} slug "${slug}" is reserved by WordPress: rename the file`)
    }

    const {args} = parseDeclaredFile(spec, filePath, raw)
    for (const [key, alsoAllowed] of Object.entries(spec.arrayArgs)) {
      const value = args[key]
      if (Object.hasOwn(args, key) && (typeof value !== 'object' || value === null) && !alsoAllowed.includes(value)) {
        const or = alsoAllowed.length > 0 ? ' (or ' + alsoAllowed.join(', ') + ')' : ''
        throw new Error(`"${key}" must be a JSON object or array${or}`)
      }
    }

    const term = spec.termArgs.find((key) => Object.hasOwn(args, key))
    if (term) throw new Error(`"${term}" creates a term, and Loopress doesn't sync terms: remove it and create the term in wp-admin`)

    const code = spec.codeArgs.find((key) => Object.hasOwn(args, key))
    if (code) throw new Error(`"${code}" runs PHP code, use a hook instead of a file for it`)

    spec.checkArgs?.(args, slug)
  }
}
