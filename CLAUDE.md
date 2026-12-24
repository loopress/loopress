# Loopress - Claude Instructions

## Worktrees

Never edit on `main`. First check the main checkout: on `main` and clean, branch there (`git checkout -b <name>`); already busy (another branch or uncommitted changes), create a worktree inside `.claude/worktrees/` (gitignored). A new worktree needs `pnpm install`, then `pnpm run schema:types` in `cli/`.

## MCP server parity

The `mcp/` package wraps CLI commands as tool calls. `mcp/test/cli-parity.test.ts` enforces the parity: every command and flag a tool passes must exist in the CLI, and every CLI command must have a tool or an entry in its `NOT_EXPOSED` map with a reason. When you add, remove, or change a CLI command (especially a `list`/`pull`/`push` under `cli/src/commands/`), run `pnpm -C mcp test`: add the missing tool or the `NOT_EXPOSED` entry, update the tool's inputs. The tool tables in `mcp/README.md` and `documentation/src/content/docs/cli/mcp.md` stay manual.

## WordPress plugin: run what CI runs before pushing

CI fails on things a quick local check misses, so a `wordpress-plugin` change runs the whole set, on the whole plugin, not only the touched directory: `composer check` (phpunit, phpstan, psalm, psalm taint analysis, phpcs, rector dry run, deptrac).
- phpcs *warnings* fail CI too, and `tests/` is checked like `src/`.
- Code WordPress calls and Psalm can't trace carries `@psalm-api`, never a `psalm.xml` entry: on the class when every public method is a WordPress callback (REST controller, `Feature`), on the constructor when only the DI container builds it, on the method for a single filter callback. Copy the neighbouring class.
- Plugin Check runs on the Light build with its own rules and ignores `phpcs.xml.dist`: Light code keeps its suppressions inline. An exception message with interpolation needs the file's `phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped` line already used in `src/`.
- Every `phpcs:ignore`/`phpcs:disable` names its sniff and gives a reason after ` -- ` (`composer cs` checks it). A sniff with no real target in a whole category of files (`tests/`) is excluded in `phpcs.xml.dist`, not line by line.
- CI runs PHP 8.2 and WordPress Plugin Check: no function newer than the plugin's minimum WordPress version (e.g. `array_is_list` needs WP 6.5).

## Changesets

`@loopress/wordpress-plugin` is CalVer, `YYYY.minor.patch`: the first number is the year, then `minor` for a feature and `patch` for a fix. `major` moves to the next year: only once a year, for the first release of January, which raises the minimum PHP version. Do not merge "Version Packages" with it before January. `@loopress/cli` and `@loopress/mcp` (one fixed group) follow plain semver. `website` and `documentation` take no changeset.

`@loopress/coding-standard` and `@loopress/php-attributes` are Composer packages in one fixed group with the plugin: same CalVer version, released together. Their `package.json` only exists for changesets, `release.yml` pushes each new version to the package's own generated repository, which Packagist reads (`scripts/publish-composer-package.mjs`). The attribute classes stay in `wordpress-plugin/src/*/Attribute/`, `php-attributes/src/` links to them. Changing one: name `@loopress/php-attributes` in the changeset too, for its changelog.

To release one group while the other waits, run the "Release PR for one group" workflow (`release-pr.yml`) and merge the PR it opens. Never name packages of both groups in one changeset: changesets then refuses to release one without the other.

A changeset sets the version and the changelog, not what ships: a release publishes all the code on `main`. So `main` stays releasable:
- A new CLI command built over several PRs has `static hidden = true`, no docs and no changeset until the last PR, which removes `hidden` and adds them. Meanwhile it has a `NOT_EXPOSED` entry (see MCP server parity). If it writes to a site, `run()` also refuses to start unless `LOOPRESS_EXPERIMENTAL` is set.
- A partial change to an existing command stays on a feature branch until it is complete.
- A `major` changeset on the CLI means 1.0.0. Before that, a breaking change is a `minor`.

## Compatibility

Breaking changes to a project's layout or `loopress.json` need no migration, fallback or deprecation path for now: change it and update the docs.

## Documentation

A change to a CLI command, a config option or a plugin behavior updates `documentation/src/content/docs/` in the same PR.

## SonarCloud

A Node script that builds a path from a CLI argument must test the raw argument with a regex or string equality right after reading it (`if (!/^(light|full)$/.test(arg)) exit`, see `wordpress-plugin/scripts/build-flavor.cjs`). An allowlist object lookup alone does not clear the finding.

## Writing style

Never use the em dash "—" in code or website content. Use a comma, a period, or rephrase the sentence instead.
