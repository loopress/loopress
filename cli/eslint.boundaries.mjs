// The folder boundaries of cli/src (cli/ARCHITECTURE.md), checked by eslint-plugin-boundaries.
// Used by eslint.config.mjs, so `pnpm lint` enforces it.
import boundaries from 'eslint-plugin-boundaries'
import {fileURLToPath} from 'node:url'

// Each kind of file in src/, as file descriptors. A file can match several: its kind is the first
// one in this list, so the most specific comes first. (No `!(name)` globs: picomatch's capture mode
// matches them unreliably.) `boundaries/no-unknown-files` fails on a file that matches none.
const FILES = [
  // The registry of descriptors: pure data, loading it loads no behavior.
  {category: 'registry', pattern: ['src/resources/index.ts', 'src/resources/descriptor.ts', 'src/resources/*/descriptor.ts']},
  // The per-resource switches dispatch over every resource, so they sit with core, above resources/.
  {category: 'core', pattern: 'src/resources/behaviors.ts'},
  // One folder per resource, captured by id: a resource never imports another one.
  {capture: ['id'], category: 'resource', pattern: 'src/resources/*/*.ts'},
  // The domain helpers shared by a core factory and its resources.
  {category: 'resource-shared', pattern: 'src/resources/*.ts'},
  // The pure plans and the state comparison they work on.
  {category: 'plan', pattern: ['src/core/*-plan.ts', 'src/core/diff-state.ts']},
  {category: 'core', pattern: 'src/core/*.ts'},
  {category: 'ports', pattern: 'src/ports/*.ts'},
  // The one module through which a command reaches the cloud, under the cloud budget.
  {category: 'cloud-facade', pattern: 'src/adapters/cloud/cloud.ts'},
  {category: 'cloud', pattern: 'src/adapters/cloud/*.ts'},
  {category: 'adapters', pattern: 'src/adapters/*/*.ts'},
  {category: 'render', pattern: 'src/render/*.ts'},
  {category: 'utils', pattern: 'src/utils/*.ts'},
  {category: 'types', pattern: 'src/types/*.ts'},
  // The machine config and the account token: read from every layer.
  {category: 'config', pattern: 'src/config/*.ts'},
  // The commands and hooks that exist for the cloud: they may fail when the API is down.
  {category: 'cloud-client', pattern: ['src/commands/plugin/audit.ts', 'src/commands/project/link.ts', 'src/hooks/prerun.ts', 'src/hooks/finally.ts']},
  // The edge: free, but the cloud only through the facade.
  {category: 'edge', pattern: ['src/*.ts', 'src/hooks/*.ts', 'src/commands/**/*.ts']},
]

const RESOURCES = ['resource', 'resource-shared']
const EVERYTHING_BUT_THE_CLOUD = ['registry', 'core', ...RESOURCES, 'plan', 'ports', 'cloud-facade', 'adapters', 'render', 'utils', 'types', 'config', 'edge']

// What each kind may import, besides itself. Every kind may import the registry (pure data) and
// the machine config.
const ALLOWED = {
  registry: ['types'],
  'resource-shared': ['resource', 'core', 'plan', 'ports', 'adapters', 'render', 'utils', 'types'],
  plan: ['utils', 'types'],
  core: [...RESOURCES, 'plan', 'ports', 'adapters', 'render', 'utils', 'types', 'cloud-facade'],
  ports: ['plan', 'adapters', 'utils', 'types'],
  'cloud-facade': ['cloud', 'adapters', 'render', 'utils', 'types'],
  cloud: ['adapters', 'render', 'utils', 'types'],
  adapters: ['plan', 'ports', 'render', 'utils', 'types'],
  render: ['utils'],
  utils: ['types'],
  types: ['utils'],
  'cloud-client': [...EVERYTHING_BUT_THE_CLOUD, 'cloud', 'cloud-client'],
  config: EVERYTHING_BUT_THE_CLOUD,
  // A command may reuse a cloud command (`project config` runs `project link`).
  edge: [...EVERYTHING_BUT_THE_CLOUD, 'cloud-client'],
}

// A file's kind is its first category (see FILES).
const kind = (kinds) => ({categories: {atIndex: {index: 0, matches: kinds}}})
const allow = (from, to) => ({allow: {to: {file: kind(to)}}, from: {file: kind([from])}})

export const boundariesConfig = {
  files: ['src/**/*.ts'],
  plugins: {boundaries},
  rules: {
    'boundaries/dependencies': [
      'error',
      {
        default: 'disallow',
        message: 'Folder boundary [{{ from.file.categories.[0] }} -> {{ to.file.categories.[0] }}], see cli/ARCHITECTURE.md.',
        policies: [
          // cloud/ modules never import each other: only the facade combines them.
          ...Object.entries(ALLOWED).map(([from, to]) => allow(from, [...(from === 'cloud' ? [] : [from]), 'registry', 'config', ...to])),
          // A resource imports its own folder, never another resource's.
          {
            allow: {to: {file: {...kind(['resource']), captured: {id: '{{ from.file.captured.id }}'}}}},
            from: {file: kind(['resource'])},
          },
          allow('resource', ['registry', 'config', 'resource-shared', 'core', 'plan', 'ports', 'adapters', 'render', 'utils', 'types']),
          // Last, so it overrides the allowances above: no file of resources/<a>/, its descriptor
          // included, imports a file of resources/<b>/, whatever the kind of either.
          {
            disallow: {to: {file: {captured: {id: '!{{ from.file.captured.id }}'}, categories: {anyOf: ['resource']}}}},
            from: {file: {categories: {anyOf: ['resource']}}},
            message: 'A resource never imports another one, see cli/ARCHITECTURE.md.',
          },
        ],
      },
    ],
    // Every file of src/ is one of the kinds above.
    'boundaries/no-unknown-files': 'error',
  },
  settings: {
    'boundaries/files': FILES,
    'boundaries/legacy-templates': false,
    'boundaries/root-path': fileURLToPath(new URL('.', import.meta.url)),
    'import/resolver': {typescript: {alwaysTryTypes: true}},
  },
}
