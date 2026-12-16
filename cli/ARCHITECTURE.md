# CLI architecture (draft)

Draft from the structure spike: only `menu` and `snippet` follow the `resources/` layout so far, and `lib/` has not been split yet. The target below is what the real refactor would build.

## Folder map

| Folder | Holds | May import |
|--------|-------|------------|
| `commands/` | oclif's command tree, one file per command id. A resource's commands are one-line re-exports (`export {default} from '../../resources/menu/push.js'`) or a family factory call (`resourcePushCommand(API_FILES_RESOURCE)`) | anything |
| `resources/<id>/` | Everything about one resource: `descriptor.ts`, `format.ts` (file shape, endpoints, parsing), `state.ts` (the `lps diff` state provider), its command classes when they are not a factory call (`push.ts`, `pull.ts`, `list.ts`, ...) | `framework/`, `site/`, `state/`, `files/`, `ui/`, `utils/`, never another resource |
| `resources/index.ts` | `RESOURCES`, the descriptors in push order: the registries are derived from it | the descriptors only |
| `framework/` (today in `lib/`) | The command framework: `base.ts`, `push-command.ts`, `diff-command.ts`, `rollback-command.ts`, the family factories (`php-files-command.ts`, `declared-type-command.ts`), `resource-selection.ts`, `push-site-steps.ts`, `hidden-aliases.ts`, `json-contract.ts`, `json-delegation.ts`, `guard-production-push.ts`, `interactive.ts`, `ci.ts` | `site/`, `state/`, `files/`, `ui/`, `utils/`, `resources/index.ts`, `cloud/` only through `cloud-budget.ts` |
| `site/` (today in `lib/`) | The WordPress side: `wp-client.ts`, `put-or-create.ts`, `capabilities.ts`, `plugin-detection.ts`, `wp-site-diagnostic.ts`, `wp-authorize-flow.ts`, `app-password-name.ts`, `rotate-app-password.ts`, `temp-admin.ts`, `bootstrap-full-install.ts`, `github-release.ts`, `environment-urls.ts`, `library-collisions.ts` | `utils/` |
| `cloud/` (today in `lib/`) | The Loopress cloud: `api-client.ts`, `account-token.ts`, `cloud-budget.ts`, `unlinked-report.ts`, `telemetry-consent.ts`, `sentry.ts` | `utils/` |
| `state/` (today in `lib/`) | Comparing and restoring: `resource-state.ts` (the registry and the providers not yet in `resources/`), `diff-state.ts`, `json-state.ts`, `snapshot-store.ts`, `site-snapshots.ts`, `child-theme-snapshot.ts`, `app-snapshot.ts`, `rollback-materialize.ts`, `lockfile-rollback.ts`, `last-seen.ts`, `local-changes.ts` | `site/`, `files/`, `utils/` |
| `files/` (today in `lib/`) | The local project: `load-files.ts`, `readdir-tolerant.ts`, `exclude.ts`, `file-tree.ts`, `find-orphaned-files.ts`, `validate-local.ts`, `dev-watch.ts`, `eject.ts`, `executable.ts`, `composer-install.ts`, `app-build.ts`, `app-manifest.ts`, `hook-warnings.ts`, `utils/resource-dirs.ts`, `utils/loopress-config.ts` | `utils/` |
| `ui/` (today in `lib/`) | The terminal and the browser: `spinner.ts`, `tty-table.ts`, `open-browser.ts`, `browser-launch.ts`, `local-callback-server.ts` | `utils/` |
| `utils/` | Pure helpers with no I/O and no project knowledge: `narrow.ts` (today in `lib/`), `pluralize.ts`, `to-slug.ts`, `version.ts`, `rename-retry.ts` | nothing in `src/` |
| `types/` | Generated and shared types | `utils/` |
| `config/`, `hooks/` | Unchanged: the machine config manager and oclif's lifecycle hooks | as today |

## Boundaries

- `utils/` imports nothing from `src/`. Today 11 `utils/` files import `lib/`: the `<x>-format.ts` files move to `resources/<id>/format.ts`, which removes most of them.
- The cloud is reached only through `cloud/cloud-budget.ts` (`withCloudBudget`): a push, a pull or a diff never waits on it and never fails because of it (principle 3). Only `framework/` and the commands that are about the cloud (`project link`, `plugin audit`, `login`) import `cloud/`.
- A resource never imports another resource. What two resources share goes to `framework/` (a family factory) or `files/`.
- A descriptor module imports types with `import type`, never `import {type X}`: under `verbatimModuleSyntax` the second keeps a side-effect import, and `resources/<id>/state.ts` importing `state/resource-state.ts` that way is an import cycle (`RESOURCE_STATE_PROVIDERS` read `MENU.state` before it existed, in the spike).
- `test/resources/registry.test.ts` checks that every descriptor agrees with each registry.

## Add a resource: these files

1. `resources/<id>/descriptor.ts`: id, availability, directory (kind, default, loopress.json key), push step, state provider.
2. `resources/<id>/format.ts`: endpoints, file shape, parsing.
3. `resources/<id>/state.ts`: the state provider.
4. `resources/<id>/{push,pull,list}.ts` (or a family factory call), and `commands/<id>/*.ts` re-exporting them.
5. `resources/index.ts`: one line, at its push position.
6. `schemas/` (loopress.json `<id>Dir`), when the directory can be overridden.
7. Only when the site may lack it: its check in `site/capabilities.ts`.
8. Not yet derived (see the spike report): the validation in `files/validate-local.ts`, the rollback materializer in `state/rollback-materialize.ts`, `dev-watch.ts` when `lps dev` watches it.
9. Outside `cli/`: an MCP tool (`mcp/test/cli-parity.test.ts` fails until it exists) and `documentation/`.
