// The folder boundaries of cli/src (cli/ARCHITECTURE.md) as `import-x/no-restricted-paths` zones,
// one per forbidden (folder, folder) pair. Used by eslint.config.mjs, so `pnpm lint` enforces it.
import {readdirSync} from 'node:fs'

// Each folder of src/. A file in none of them (commands/, config/, hooks/) is free.
const GROUPS = {
  // The registry of descriptors: pure data, imports nothing but descriptors.
  registry: ['src/resources/index.[t]s', 'src/resources/descriptor.[t]s', 'src/resources/*/descriptor.ts'],
  // One folder per resource, and the domain helpers shared by a core factory and its resources.
  resources: ['src/resources/!(index|descriptor|behaviors).ts', 'src/resources/*/!(descriptor).ts'],
  // The pure plans and the state comparison they work on.
  plan: ['src/core/*-plan.ts', 'src/core/diff-state.[t]s'],
  // The generic use cases: the command factories and the apply steps. The per-resource switches
  // (resources/behaviors.ts) dispatch over every resource, so they sit here, above resources/.
  core: ['src/core/!(*-plan|diff-state).ts', 'src/resources/behaviors.[t]s'],
  ports: ['src/ports/*.ts'],
  cloud: ['src/adapters/cloud/*.ts'],
  adapters: ['src/adapters/!(cloud)/*.ts'],
  render: ['src/render/*.ts'],
  utils: ['src/utils/*.ts'],
  types: ['src/types/*.ts'],
}

// What each folder may import, besides itself. Every folder may import the registry (pure data).
// `cloud-facade`: adapters/cloud/cloud.ts only, where every call runs under withCloudBudget.
const ALLOWED = {
  registry: ['types'],
  resources: ['registry', 'core', 'plan', 'ports', 'adapters', 'render', 'utils', 'types'],
  plan: ['registry', 'utils', 'types'],
  core: ['registry', 'plan', 'resources', 'ports', 'adapters', 'render', 'utils', 'types', 'cloud-facade'],
  ports: ['registry', 'plan', 'adapters', 'utils', 'types'],
  cloud: ['registry', 'adapters', 'render', 'utils', 'types'],
  adapters: ['registry', 'plan', 'ports', 'render', 'utils', 'types'],
  render: ['registry', 'utils'],
  utils: ['registry', 'types'],
  types: ['registry', 'utils'],
}

const forbidden = (target, allowed) =>
  Object.entries(GROUPS)
    .filter(([group]) => group !== target && !allowed.includes(group))
    .map(([group, files]) => {
      const message = `Folder boundary [${target} -> ${group}], see cli/ARCHITECTURE.md.`
      // `except` needs a single directory in `from`, its paths relative to it.
      if (group === 'cloud' && allowed.includes('cloud-facade')) {
        return {except: ['./cloud.ts'], from: 'src/adapters/cloud', message, target: GROUPS[target]}
      }

      return {from: files, message, target: GROUPS[target]}
    })

// A resource never imports another one.
const RESOURCE_DIRS = readdirSync(new URL('src/resources', import.meta.url), {withFileTypes: true})
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)

export const boundaryZones = [
  ...Object.entries(ALLOWED).flatMap(([target, allowed]) => forbidden(target, allowed)),
  ...RESOURCE_DIRS.map((id) => ({
    from: RESOURCE_DIRS.filter((other) => other !== id).map((other) => `src/resources/${other}`),
    message: 'A resource never imports another one, see cli/ARCHITECTURE.md.',
    target: `src/resources/${id}`,
  })),
]
