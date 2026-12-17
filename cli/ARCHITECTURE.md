# CLI architecture (draft)

Draft from the structure spike (rounds 1 and 2): only `menu` and `snippet` follow the `resources/` layout so far, and `lib/` has not been split yet. The target below is what the real refactor would build. `pnpm lint:boundaries` (`eslint.boundaries.mjs`) checks today's files against it and lists the violations; it is not part of `pnpm lint`.

## Folder map

| Folder | Holds | May import |
|--------|-------|------------|
| `commands/` | oclif's command tree, one file per command id. A resource's commands are one-line re-exports (`export {default} from '../../resources/menu/push.js'`) or a family factory call (`resourcePushCommand(API_FILES_RESOURCE)`) | anything |
| `resources/index.ts`, `resources/descriptor.ts`, `resources/<id>/descriptor.ts` (the registry) | `RESOURCES`, the descriptors in push order, and the `ResourceDescriptor` type. Pure data: the registries (`RESOURCE_IDS`, `PUSH_TARGETS`, the directory defaults) derive from it | `types/` only, with `import type` (lint error otherwise) |
| `resources/<id>/` | Everything else about one resource: `format.ts` (file shape, endpoints, parsing), `state.ts` (the `lps diff` state provider), `validate.ts` (its part of `lps validate`), `rollback.ts` (snapshot back to files), `behavior.ts` (those three as one `ResourceBehavior`), its command classes when they are not a factory call. Also, still in `lib/`: `app-build`, `app-manifest`, `app-snapshot` (app), `child-theme-snapshot` (template, part), `lockfile-rollback` (composer, plugin, theme version) | `framework/`, `site/`, `state/`, `files/`, `ui/`, `utils/`, the registry, never another resource |
| `resources/behaviors.ts` | `RESOURCE_BEHAVIORS`, each described resource's behavior by id | the resources' `behavior.ts` |
| `framework/` (today in `lib/`) | The command framework: `base.ts` (split, see below), `push-command.ts`, `diff-command.ts`, `rollback-command.ts`, `dev-watch.ts`, the family factories and their specs (`php-files-command.ts`, `declared-type-command.ts`, `utils/declared-type-format.ts`), `resource-selection.ts`, `push-site-steps.ts`, `hidden-aliases.ts`, `json-delegation.ts`, `guard-production-push.ts`, `interactive.ts`. And the modules that dispatch over every resource: `resource-state.ts` (`RESOURCE_STATE_PROVIDERS`), `validate-local.ts`, `rollback-materialize.ts`, `eject.ts` | everything but `cloud/`, which it reaches only through `cloud/cloud.ts` |
| `cloud/` (today in `lib/`) | The Loopress cloud: `cloud.ts` (the facade: `sendCloudReport`, best effort under `withCloudBudget`), `api-client.ts`, `account-token.ts`, `cloud-budget.ts`, `unlinked-report.ts`, `telemetry-consent.ts`, `sentry.ts` | `ui/`, `utils/` |
| `site/` (today in `lib/`) | The WordPress side: `wp-client.ts`, `put-or-create.ts`, `capabilities.ts`, `environment-type.ts`, `plugin-detection.ts`, `wp-site-diagnostic.ts`, `wp-authorize-flow.ts`, `app-password-name.ts`, `rotate-app-password.ts`, `temp-admin.ts`, `bootstrap-full-install.ts`, `github-release.ts`, `environment-urls.ts`, `library-collisions.ts` | `ui/`, `utils/` |
| `state/` (today in `lib/`) | Comparing and snapshotting, for any resource: `resource-state-provider.ts` (the provider type, no runtime import), `diff-state.ts`, `json-state.ts`, `snapshot-store.ts`, `site-snapshots.ts`, `last-seen.ts`, `local-changes.ts` | `site/`, `files/`, `utils/` |
| `files/` (today in `lib/`) | The local project, for any resource: `load-files.ts`, `readdir-tolerant.ts`, `exclude.ts`, `file-tree.ts`, `find-orphaned-files.ts`, `validate-files.ts`, `snapshot-files.ts`, `executable.ts`, `composer-install.ts`, `hook-warnings.ts`, `utils/resource-dirs.ts`, `utils/loopress-config.ts` | `utils/` |
| `ui/` (today in `lib/`) | The terminal and the browser: `spinner.ts`, `tty-table.ts`, `open-browser.ts`, `browser-launch.ts`, `local-callback-server.ts` | `utils/` |
| `utils/` | Pure helpers with no project knowledge: `narrow.ts`, `ci.ts`, `json-contract.ts` (today in `lib/`), `pluralize.ts`, `to-slug.ts`, `version.ts`, `rename-retry.ts`, `php-top-level.ts` | `types/` |
| `types/` | Generated and shared types | `utils/` |
| `config/`, `hooks/` | Unchanged: the machine config manager and oclif's lifecycle hooks | as today |

Every folder may import the registry. The `<x>-format.ts` files and the other per-resource helpers still in `utils/` (`acf-format`, `block-format`, `form-format`, `option-format`, `page-format`, `template-format`, `theme-styles-format`, `theme-css`, `themes`, `plugins`, `plugin-sync`, `composer`, `wporg`, `api-namespace`, `broken-urls`) go to their `resources/<id>/`.

## Boundaries

- A descriptor is pure data. `resources/index.ts` and the descriptors import nothing from `lib/`, `utils/` or a resource's behavior, not even a type (`import-x/no-restricted-paths`, error in `pnpm lint`). Loading the list of resources loads no state, validation or rollback code: the round 1 cycle (`resource-state.ts` -> descriptor -> `state.ts` -> `resource-state.ts`) has no edge left to come back through.
- Behavior is reached by id through `RESOURCE_BEHAVIORS`, imported only by the dispatching modules (`framework/`). A resource's behavior imports the shared helpers (`state/resource-state-provider.ts`, `files/validate-files.ts`, `files/snapshot-files.ts`), never the dispatcher itself.
- In `resources/`, a type-only import is `import type` (`@typescript-eslint/no-import-type-side-effects`): under `verbatimModuleSyntax`, `import {type X}` stays in the emitted JS as `import {} from`, a runtime edge `import-x/no-cycle` does not see. The real refactor turns this on for all of `src/` (72 imports in 57 files today, autofixable).
- The cloud: the framework reaches it only through `cloud/cloud.ts`, whose calls run under `withCloudBudget` and never throw (principle 3: a push, a pull or a diff never waits on the cloud for long and never fails because of it). The commands that are about the cloud (`project link`, `plugin audit`) and the oclif hooks (telemetry consent, Sentry) import `cloud/` directly: they exist for it.
- `utils/` knows nothing about the project. `site/` and `cloud/` do not know each other: the HTTP helpers they share (`parseBody`, `responseOf`, `REQUEST_TIMEOUT_MS`, today in `wp-client.ts`) go to `utils/`.
- A resource never imports another resource. What two resources share goes to `framework/` (a family factory) or `files/`.
- `test/resources/registry.test.ts` checks that every descriptor agrees with each registry and has a behavior, and that every id of `RESOURCE_IDS`, `PUSH_TARGETS` and `RESOURCE_STATE_PROVIDERS` is described or listed as not yet described.

## `base.ts` target

`LoopressCommand` (703 lines, 20 local imports) keeps the oclif lifecycle and delegates to plain modules, each with an explicit context instead of `this`:

| Piece | Methods | Goes to |
|-------|---------|---------|
| Command core | flags, `init`, `log` and the held logs, `listrRenderer`, `rootDir` | `framework/command.ts` |
| Site connection | `resolveEnvironment`, `pickEnvironment`, `assertTyped`, `wp`, `capabilities`, `assertSiteSupportsResource`, `assertLocalTypeMatchesSite`, `warnOnEnvironmentTypeMismatch`, `maybeAutoRotate`, `logCiRefreshHint` | `site/connection.ts` |
| Pull bookkeeping | `pullDirectory`, `findPullOrphans`, `removeOrphanedFiles`, `recordPulledKeys`, `recordWrittenStateId`, `writtenState`, `commitLastSeen` | `framework/pull-session.ts` |
| Local changes guard | `guardLocalChanges`, `guardOutsideGit`, `settleLocalChanges` | `files/local-changes-guard.ts` |
| Removal with a snapshot | `removeWithSnapshot`, `siteSnapshots` | `framework/remove.ts` |
| Paths | `resolveAcfPath`, `resolveAppsPath`, ... (7) | deleted: `resolveResourceDir(descriptor.directory.kind, ...)` |

## Add a resource: these files

1. `resources/<id>/descriptor.ts`: id, availability, directory (kind, default, loopress.json key), push step.
2. `resources/<id>/format.ts`: endpoints, file shape, parsing.
3. `resources/<id>/state.ts`, `validate.ts`, `rollback.ts`, and `behavior.ts` grouping them.
4. `resources/<id>/{push,pull,list}.ts` (or a family factory call), and `commands/<id>/*.ts` re-exporting them.
5. `resources/index.ts` and `resources/behaviors.ts`: one line each.
6. `schemas/` (loopress.json `<id>Dir`), when the directory can be overridden.
7. Only when the site may lack it: its check in `site/capabilities.ts`.
8. Not yet derived: `lps eject` (`framework/eject.ts`), `dev-watch.ts` when `lps dev` watches it, the position of its `lps validate` problems and of its `lps diff` section (both follow their own order today, see the spike report).
9. Outside `cli/`: an MCP tool (`mcp/test/cli-parity.test.ts` fails until it exists) and `documentation/`.
