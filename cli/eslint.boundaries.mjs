// The folder boundaries of the target structure (obsidian CLI Architecture) as an import rule,
// measured against today's files (lib/ is not split yet, so each target folder is a list of file
// names). Not part of `pnpm lint` until it reaches 0: it lists the violations the refactor still
// has to remove. Run with `pnpm lint:boundaries`, which prints the count per boundary.
import oclif from 'eslint-config-oclif'
import {defineConfig, globalIgnores} from 'eslint/config'

// `[t]s`: a glob, so import-x accepts a file list mixed with globs.
const lib = (...names) => names.map((name) => `src/lib/${name}.[t]s`)
const utils = (...names) => names.map((name) => `src/utils/${name}.[t]s`)

// Today's file -> target folder. A file not listed here (commands/, config/, hooks/) is free.
const GROUPS = {
  // The registry of descriptors: pure data, imports nothing but descriptors.
  registry: ['src/resources/index.[t]s', 'src/resources/descriptor.[t]s', 'src/resources/*/descriptor.ts'],
  resources: [
    'src/resources/behavior.[t]s',
    'src/resources/*/!(descriptor).ts',
    // The formats and domain helpers still in utils/, each going to its resources/<id>/.
    // Per-resource modules still in lib/: the app, the child theme, the Composer lock (composer,
    // plugin, theme version).
    ...lib('app-build', 'app-manifest', 'app-snapshot', 'child-theme-snapshot', 'lockfile-rollback'),
    ...utils('acf-format', 'api-namespace', 'block-format', 'broken-urls', 'composer', 'form-format', 'option-format', 'page-format', 'plugin-sync', 'plugins', 'template-format', 'theme-css', 'theme-styles-format', 'themes', 'wporg'),
  ],
  // The generic use cases: pure plans over states.
  core: ['src/core/*.ts'],
  framework: [
    ...lib('base', 'declared-type-command', 'dev-watch', 'diff-command', 'guard-production-push', 'hidden-aliases', 'interactive', 'json-delegation', 'php-files-command', 'push-command', 'push-site-steps', 'resource-selection', 'rollback-command'),
    // The per-resource switches: they dispatch over every resource, so they sit above resources/.
    ...lib('eject', 'resource-state', 'rollback-materialize', 'validate-local'),
    'src/resources/behaviors.[t]s',
    // A family spec, next to its factory.
    ...utils('declared-type-format'),
  ],
  cloud: lib('account-token', 'api-client', 'cloud', 'cloud-budget', 'sentry', 'telemetry-consent', 'unlinked-report'),
  site: lib('app-password-name', 'bootstrap-full-install', 'capabilities', 'environment-type', 'environment-urls', 'github-release', 'library-collisions', 'plugin-detection', 'put-or-create', 'rotate-app-password', 'temp-admin', 'wp-authorize-flow', 'wp-client', 'wp-site-diagnostic'),
  state: lib('diff-state', 'json-state', 'last-seen', 'local-changes', 'resource-state-provider', 'site-snapshots', 'snapshot-store'),
  files: [
    ...lib('composer-install', 'exclude', 'executable', 'file-tree', 'find-orphaned-files', 'hook-warnings', 'load-files', 'readdir-tolerant', 'snapshot-files', 'validate-files', 'write-json-file'),
    ...utils('loopress-config', 'resource-dirs'),
  ],
  ui: lib('browser-launch', 'local-callback-server', 'open-browser', 'spinner', 'tty-table'),
  utils: [...lib('ci', 'json-contract', 'narrow'), ...utils('php-top-level', 'pluralize', 'rename-retry', 'to-slug', 'version')],
  types: ['src/types/*.ts'],
}

// What each folder may import, besides itself. Every folder may import the registry (pure data).
const ALLOWED = {
  registry: ['types'],
  resources: ['registry', 'framework', 'site', 'state', 'files', 'ui', 'utils', 'types'],
  core: ['registry', 'state', 'utils', 'types'],
  framework: ['registry', 'core', 'resources', 'site', 'state', 'files', 'ui', 'utils', 'types', 'cloud-facade'],
  cloud: ['registry', 'ui', 'utils', 'types'],
  site: ['registry', 'ui', 'utils', 'types'],
  state: ['registry', 'site', 'files', 'utils', 'types'],
  files: ['registry', 'utils', 'types'],
  ui: ['registry', 'utils'],
  utils: ['registry', 'types'],
  types: ['registry', 'utils'],
}

// The one cloud module framework/ may import: every call in it runs under withCloudBudget.
const CLOUD_FACADE = lib('cloud')

// One zone per forbidden (folder, folder) pair, so the count reads per boundary.
const forbidden = (target, allowed) =>
  Object.entries(GROUPS)
    .filter(([group]) => group !== target && !allowed.includes(group))
    .map(([group, files]) => ({
      from: group === 'cloud' && allowed.includes('cloud-facade') ? files.filter((file) => !CLOUD_FACADE.includes(file)) : files,
      message: `[${target} -> ${group}]`,
      target: GROUPS[target],
    }))
const zones = Object.entries(ALLOWED).flatMap(([target, allowed]) => forbidden(target, allowed))

// A resource never imports another one.
const DESCRIBED = ['declared-type', 'menu', 'php-files', 'snippet']
for (const id of DESCRIBED) {
  zones.push({
    from: DESCRIBED.filter((other) => other !== id).map((other) => `src/resources/${other}`),
    message: '[resource -> resource]',
    target: `src/resources/${id}`,
  })
}

export default defineConfig([
  globalIgnores(['dist/**', 'src/types/*.generated.ts']),
  // Only the parser, the import plugin and its resolver from eslint-config-oclif, no rule.
  ...oclif.filter((config) => config.name !== 'mocha/recommended').map(({rules: _rules, ...config}) => config),
  {
    files: ['src/**/*.ts'],
    linterOptions: {reportUnusedDisableDirectives: 'off'},
    rules: {'import-x/no-restricted-paths': ['error', {zones}]},
  },
])
