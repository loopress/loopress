# CLI architecture

How `cli/src` is laid out, which folder may import which, and the files to touch for the two
common changes: a new resource and a new write policy.

## Folder map

```
src/
  commands/          oclif entry points, one folder per resource: flags in, a result returned
  core/              the generic use cases: pull, push, diff, rollback, rm, validate, eject
    *-plan.ts        pure plans: local state + site state + last-seen -> what changes, what is refused
    diff-state.ts    the state comparison the plans work on (pure)
  resources/         one folder per resource, and the registry
    index.ts         RESOURCES: every descriptor, in push order (pure data)
    descriptor.ts    the ResourceDescriptor type
    behavior.ts      the ResourceBehavior type: read, compare, validate, roll back one item
    behaviors.ts     RESOURCE_BEHAVIORS: the behavior of each resource, by id
    <id>/            descriptor.ts, behavior.ts, format, state, validate, rollback
  ports/             the contracts the core and the resources code against
  adapters/
    wordpress/       the REST client, capabilities, site connection and credentials
    files/           the project files: loopress.json, resource directories, excludes, loading
    state/           last-seen, local changes, snapshots
    cloud/           the Loopress API, telemetry, crash reports (cloud.ts is the facade)
    browser/         opening a browser and the local callback server
    prompts/         interactive confirmations
  render/            terminal output: spinner, tables
  utils/             pure helpers: narrowing, JSON contract, pluralize, slugs, versions
  config/            the machine config and the account token
  hooks/             oclif hooks (init, prerun, finally)
  types/             shared types and the types generated from the JSON schemas
```

Tests mirror this layout under `test/`.

## Dependency rule

Dependencies point inward: the plans are pure, input and output sit at the edge.

| Folder | May import |
|--------|-----------|
| `resources/index.ts`, `descriptor.ts`, `*/descriptor.ts` (the registry) | other descriptors, `types/` |
| `core/*-plan.ts`, `core/diff-state.ts` | registry, `utils/`, `types/` |
| `core/`, `resources/behaviors.ts` | everything but the cloud, except `adapters/cloud/cloud.ts` |
| `resources/` | registry, `core/`, `ports/`, `adapters/` (not the cloud), `render/`, `utils/`, `types/` |
| `ports/` | registry, the plans, `adapters/` (for their types), `utils/`, `types/` |
| `adapters/cloud/` | registry, other adapters, `render/`, `utils/`, `types/` |
| `adapters/*` | registry, the plans, `ports/`, `render/`, `utils/`, `types/`, each other |
| `render/` | registry, `utils/` |
| `utils/` | registry, `types/` |
| `types/` | registry, `utils/` |

`commands/`, `config/` and `hooks/` are free. On top of the table:

- A resource never imports another resource (`resources/<a>/` never imports `resources/<b>/`).
- The cloud is reached through one module, `adapters/cloud/cloud.ts`, which runs every call under
  the cloud budget and swallows its errors. Only `commands/plugin/audit.ts`,
  `commands/project/link.ts` and the `prerun`/`finally` hooks import the rest of `adapters/cloud/`.
- No import cycle through `resources/`.

`pnpm lint` enforces all of it with `eslint-plugin-boundaries`: `eslint.boundaries.mjs` gives each
file of `src/` its kind (the first glob that matches) and lists what each kind may import, every
other import fails. A new file in one of these folders is covered without editing it, a file in a
new folder fails `boundaries/no-unknown-files` until it gets a kind. `config/` (the machine config
and the account token) may be imported from every folder.

`core/` and `resources/` call the WordPress client and the file adapters directly, on purpose:
there is one site backend, an interface in front of it would have one implementation. `ports/`
holds the contracts that do have several: `ResourceStateProvider` (one per resource) and
`CommandContext`.

## Where a resource lives

Two folders, both named after the resource id:

- `src/commands/<id>/`: the command classes (`list`, `pull`, `push`, `rm`), where oclif finds them.
  Flags, the calls to the `core/` factories and to the resource's own code, the result `--json`
  returns. `diff.ts` and `rollback.ts` are one call to a `core/` factory.
- `src/resources/<id>/`: everything else about it, what `core/` dispatches to: its descriptor,
  its file format, how to read its state, validate its files and roll it back.

Anything that names one resource lives in one of these two folders. `core/` never tests a
resource id: a difference between resources is a field of its descriptor or of its behavior.

## Add a resource

1. `src/resources/<id>/descriptor.ts`: id, availability, directory, push command, label. Pure data.
2. `src/resources/index.ts`: export it and add it to `RESOURCES`, at its place in the push order.
3. `src/resources/<id>/`: its format, `state.ts` (a `ResourceStateProvider`), `validate.ts`,
   `rollback.ts`, then `behavior.ts` to collect them.
4. `src/resources/behaviors.ts`: add its behavior to `RESOURCE_BEHAVIORS`. With a state, `lps diff`
   and the push preview compare it from there (`RESOURCE_STATE_PROVIDERS` is derived). A state
   kept only for its rollback (`plugin` and `composer` compare their lockfile) goes in
   `ROLLBACK_ONLY_STATE` in `src/core/resource-state.ts`, or `lps diff` compares it too.
5. With a directory: its `<id>Dir` key in the `loopress.json` schema (then `pnpm run schema:types`),
   and its entries in `RESOURCE_DIR_DEFAULTS` and `CONFIG_KEY` in
   `src/adapters/files/resource-dirs.ts`, read from its descriptor.
6. `src/commands/<id>/`: the command classes (`list.ts`, `pull.ts`, `push.ts`, `rm.ts`), its
   directory from `resolveResourceDir('<id>', ...)`, and `diff.ts` / `rollback.ts` from the
   `core/` factories.
7. If it is backed by a plugin: its capability in `src/adapters/wordpress/capabilities.ts`.
8. `test/resources/registry.test.ts` checks the descriptor against the registry. Add its tests
   under `test/resources/<id>/` and `test/commands/<id>/`, its MCP tools in `mcp/` (see
   `mcp/test/cli-parity.test.ts`), and its documentation page.

## Add a policy

A rule on what a write may do (a refusal, a flag that unlocks it, a snapshot first) goes in the
plan of that write, once, for every resource:

- pull: `src/core/pull-plan.ts` (applied by `src/core/pull-apply.ts`)
- push: `src/core/push-plan.ts` (applied by `src/core/push-command.ts`)
- rm: `src/core/rm-plan.ts` (applied by `src/core/rm-apply.ts`)
- rollback: `src/core/rollback-plan.ts` (applied by `src/core/rollback-command.ts`)

The plans are pure: their tests in `test/core/` need no site and no files. A resource only says how
to read, compare and write one item, never whether it may.
