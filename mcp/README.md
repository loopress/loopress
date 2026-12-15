# @loopress/mcp

An MCP (Model Context Protocol) server exposing Loopress CLI operations as tool calls, so an AI
agent can pull and push snippets, REST routes, hooks, ACF objects, forms, nav menus, custom post types, taxonomies, post meta, roles, block patterns, options, Global Styles, plugins, themes and Composer dependencies on a WordPress
site (plus push, list and diff static pages and block templates, which don't support pull, and deploy
single-page apps), one resource at a time or all at once, plus check project status. Ships as the
`lps-mcp` binary.

It does not reimplement any of that logic: every tool runs the CLI with `--json` and parses its
stdout. The CLI is an optional peer dependency: `@loopress/cli`'s `bin/run.js` is resolved next to
this package and started with the running Node (never the `lps` shim, which Windows can't spawn
without a shell), falling back to `lps` on `PATH` when it can't be resolved (pnpm, Volta, a
separate npm prefix). That fallback is looked up in absolute `PATH` entries only, never the
working directory, then run through [`tinyexec`](https://github.com/tinylibs/tinyexec), which
escapes arguments for `cmd.exe` on Windows. On timeout the whole process tree is killed.

## Requirements

- [`@loopress/cli`](../cli) installed and on `PATH` (`npm install -g @loopress/cli`)
- A `loopress.json` already set up in the directory the MCP client launches the server from
  (`lps init`), since tools resolve paths relative to that `cwd`, same as running `lps` by hand
- WordPress authentication already done via the CLI (`lps project config`). The MCP server itself
  never handles auth, it only calls `lps`, which reads the stored Application Password.

## Installation

```bash
npm install -g @loopress/mcp
```

Then point your MCP client at the `lps-mcp` binary. For example, in Claude Code:

```bash
claude mcp add loopress -- lps-mcp
```

Or in a JSON-based client config (Claude Desktop, etc.):

```json
{
  "mcpServers": {
    "loopress": {
      "command": "lps-mcp"
    }
  }
}
```

On Windows, npm installs `lps-mcp` as a `.cmd` shim, so launch it through `cmd`:
`claude mcp add loopress -- cmd /c lps-mcp`, or `"command": "cmd", "args": ["/c", "lps-mcp"]` in a
JSON config.

The server communicates over stdio and takes no CLI arguments of its own.

On connect it sends the agent `instructions` (`src/instructions.ts`): what a Loopress project is, and the documentation page of each resource's file format. A test checks every link points to an existing page in `documentation/`.

## Tools

| Tool | Mutating | Args | Description |
|------|----------|------|-------------|
| `snippet_push` | Yes | `env?`, `path?`, `noPrune?`, `overwrite?`, `confirmation?` | Push local snippet files to WordPress (also deletes site snippets not present locally, `noPrune` keeps them) |
| `snippet_pull` | No | `env?`, `overwrite?`, `path?` | Pull snippets from WordPress into local files |
| `snippet_list` | No | `env?` | List snippets currently on WordPress |
<<<<<<< Updated upstream
| `snippet_rm` | Yes | `env?`, `slug`, `confirmation?` | Remove one snippet from WordPress by id |
| `snippet_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore snippets to the snapshot saved automatically before an earlier `snippet_push` (`list` shows what's available) |
| `route_push` | Yes | `env?`, `path?`, `noPrune?`, `overwrite?`, `confirmation?` | Push local REST route files to WordPress (also deletes server-side files not present locally, `noPrune` keeps them) |
| `route_pull` | No | `env?`, `overwrite?`, `path?` | Pull REST route files from WordPress |
| `route_list` | No | `env?` | List REST route files currently on WordPress (flags each route `public`) |
| `route_rm` | Yes | `env?`, `slug`, `confirmation?` | Remove one REST route file from WordPress |
| `route_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore REST route files to the snapshot saved automatically before an earlier `route_push` (`list` shows what's available) |
| `hook_push` | Yes | `env?`, `path?`, `noPrune?`, `overwrite?`, `confirmation?` | Push local hook files to WordPress (also deletes server-side files not present locally, `noPrune` keeps them). The result carries `warnings` for a restricting hook (`user_has_cap`, ...) declared without `onError: 'throw'` |
=======
| `snippet_rm` | Yes | `env?`, `slug`, `confirmToken?` | Remove one snippet from WordPress by id |
| `snippet_rollback` | Yes | `env?`, `path?`, `list?`, `to?`, `confirmToken?` | Restore snippets to the snapshot saved automatically before an earlier `snippet_push` (`list` shows what's available) |
| `route_push` | Yes | `env?`, `path?`, `noPrune?`, `overwrite?`, `confirmToken?` | Push local REST route files to WordPress (also deletes server-side files not present locally, `noPrune` keeps them) |
| `route_pull` | No | `env?`, `overwrite?`, `path?` | Pull REST route files from WordPress |
| `route_list` | No | `env?` | List REST route files currently on WordPress (flags each route `public`) |
| `route_rm` | Yes | `env?`, `slug`, `confirmToken?` | Remove one REST route file from WordPress |
| `route_rollback` | Yes | `env?`, `path?`, `list?`, `to?`, `confirmToken?` | Restore REST route files to the snapshot saved automatically before an earlier `route_push` (`list` shows what's available) |
| `hook_push` | Yes | `env?`, `path?`, `noPrune?`, `overwrite?`, `confirmToken?` | Push local hook files to WordPress (also deletes server-side files not present locally, `noPrune` keeps them) |
>>>>>>> Stashed changes
| `hook_pull` | No | `env?`, `overwrite?`, `path?` | Pull hook files from WordPress |
| `hook_list` | No | `env?` | List hook files (WordPress actions, filters, and cron jobs) currently on WordPress |
| `hook_rm` | Yes | `env?`, `slug`, `confirmation?` | Remove one hook file (action, filter, cron) from WordPress |
| `hook_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore hook files to the snapshot saved automatically before an earlier `hook_push`, deleting what that push added (`list` shows what's available) |
| `block_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push local dynamic blocks (`blocks/<slug>/` folders) to WordPress |
| `block_pull` | No | `env?`, `overwrite?`, `path?` | Pull dynamic blocks from WordPress |
| `block_list` | No | `env?` | List the dynamic blocks Loopress registers, with their load and render errors |
| `block_rm` | Yes | `env?`, `slug`, `confirmation?` | Remove one dynamic block from WordPress |
| `block_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore dynamic blocks to the snapshot saved automatically before an earlier `block_push` (`list` shows what's available) |
| `page_push` | Yes | `env?`, `slug?`, `overwrite?`, `confirmation?` | Push local static HTML pages (`pages/<slug>.html`) to WordPress, or only `slug` |
| `page_list` | No | `env?` | List the static pages managed by Loopress on WordPress (slug, status, URL) |
| `page_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore static pages to the snapshot saved automatically before an earlier `page_push` (`list` shows what's available) |
| `theme_child_push` | Yes | `env?`, `confirmation?` | Push local block templates (`theme/templates/<slug>.html`), parts (`theme/parts/<slug>.html`) and theme CSS (`theme/css/`, `theme/blocks/`) as the files of the Loopress child theme |
| `theme_child_list` | No | `env?` | Show the Loopress child theme: active or not, its templates and parts, and Site Editor edits |
| `theme_child_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore the Loopress child theme (templates, parts, theme CSS) to the snapshot saved automatically before an earlier `theme_child_push`, removing what that push added (`list` shows what's available) |
| `app_push` | Yes | `env?`, `name?`, `noBuild?`, `confirmation?` | Build (package.json `build` script) and push single-page app bundles (`apps/<name>/dist/`) to WordPress |
| `app_pull` | No | `env?`, `overwrite?`, `path?` | Pull single-page app bundles from WordPress into local files |
| `app_list` | No | `env?` | List single-page apps currently deployed to WordPress |
| `app_rm` | Yes | `env?`, `name`, `confirmation?` | Remove a single-page app from WordPress |
| `app_rollback` | Yes | `env?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore app builds to the snapshot saved automatically before an earlier `app_push` (`list` shows what's available) |
| `acf_push` | Yes | `env?`, `path?`, `type?`, `overwrite?`, `confirmation?` | Push local ACF field groups, post types, taxonomies and options pages to WordPress |
| `acf_pull` | No | `env?`, `overwrite?`, `path?`, `type?` | Pull ACF objects from WordPress into local files |
| `acf_list` | No | `env?`, `type?` | List ACF objects currently on WordPress |
| `acf_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore ACF objects to the snapshot saved automatically before an earlier `acf_push` (`list` shows what's available) |
| `menu_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push local nav menus and the active theme menu locations to WordPress |
| `menu_pull` | No | `env?`, `overwrite?`, `path?` | Pull nav menus and the active theme menu locations from WordPress into local files |
| `menu_list` | No | `env?` | List nav menus and the active theme menu locations currently on WordPress |
| `menu_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore nav menus and menu locations to the snapshot saved automatically before an earlier `menu_push` (`list` shows what's available) |
| `cpt_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push local `cpt/<slug>.json` custom post types to WordPress (create or update only) |
| `cpt_pull` | No | `env?`, `overwrite?`, `path?` | Pull the custom post types Loopress manages into `cpt/<slug>.json` files |
| `cpt_list` | No | `env?` | List the post types registered on WordPress and where each comes from |
| `cpt_rm` | Yes | `slug`, `env?`, `confirmation?` | Stop registering a Loopress custom post type (its posts stay in the database, hidden) |
| `cpt_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore custom post types to the snapshot saved automatically before an earlier `cpt_push` (`list` shows what's available) |
| `taxonomy_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push local `taxonomies/<slug>.json` taxonomies to WordPress (create or update only, never their terms) |
| `taxonomy_pull` | No | `env?`, `overwrite?`, `path?` | Pull the taxonomies Loopress manages into `taxonomies/<slug>.json` files |
| `taxonomy_list` | No | `env?` | List the taxonomies registered on WordPress, where each comes from and the post types it attaches to |
| `taxonomy_rm` | Yes | `slug`, `env?`, `confirmation?` | Stop registering a Loopress taxonomy (its terms stay in the database, hidden) |
| `taxonomy_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore taxonomies to the snapshot saved automatically before an earlier `taxonomy_push` (`list` shows what's available) |
| `meta_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push local `meta/<post-type>.json` meta keys to WordPress (create or update only, never their values) |
| `meta_pull` | No | `env?`, `overwrite?`, `path?` | Pull the post meta keys Loopress manages into `meta/<post-type>.json` files |
| `meta_list` | No | `env?` | List the meta keys registered for each post type on WordPress, and whether Loopress declares them |
| `meta_rm` | Yes | `slug`, `env?`, `confirmation?` | Stop registering the Loopress meta keys of one post type (their values stay in the database) |
| `meta_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore post meta keys to the snapshot saved automatically before an earlier `meta_push` (`list` shows what's available) |
| `role_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push local `roles/<slug>.json` roles to WordPress (create or update only, never changes which users have them) |
| `role_pull` | No | `env?`, `overwrite?`, `path?` | Pull the roles Loopress manages into `roles/<slug>.json` files |
| `role_list` | No | `env?` | List the user roles on WordPress, where each comes from and how many users have it |
| `role_rm` | Yes | `slug`, `env?`, `confirmation?` | Stop registering a Loopress role (its users keep it, with no capability) |
| `role_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore roles to the snapshot saved automatically before an earlier `role_push` (`list` shows what's available) |
| `pattern_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push local `patterns/<slug>.html` block patterns to WordPress, registered as `loopress/<slug>` (create or update only) |
| `pattern_pull` | No | `env?`, `overwrite?`, `path?` | Pull the block patterns Loopress manages into `patterns/<slug>.html` files |
| `pattern_list` | No | `env?` | List the block patterns registered by Loopress, the theme and plugins |
| `pattern_rm` | Yes | `slug`, `env?`, `confirmation?` | Stop registering a Loopress block pattern (references to it render nothing) |
| `pattern_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore block patterns to the snapshot saved automatically before an earlier `pattern_push` (`list` shows what's available) |
| `option_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push locally tracked, non-readonly options to WordPress |
| `option_pull` | No | `env?`, `overwrite?`, `path?` | Refresh locally tracked options from WordPress |
| `option_list` | No | `env?`, `noCore?` | List WordPress option names and autoload flags currently on the site (names only, never values) |
| `option_add` | No | `env?`, `name` | Fetch a WordPress option by name and start tracking it locally |
| `option_rm` | Yes | `env?`, `name`, `path?`, `localOnly?`, `confirmation?` | Stop tracking an option locally and delete it from WordPress (`localOnly` skips the delete) |
| `option_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore tracked options to the snapshot saved automatically before an earlier `option_push` (`list` shows what's available) |
| `form_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push local form files to WordPress |
| `form_pull` | No | `env?`, `overwrite?`, `path?` | Pull forms from WordPress into local files |
| `form_list` | No | `env?` | List forms currently on WordPress |
| `form_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore forms to the snapshot saved automatically before an earlier `form_push` (`list` shows what's available) |
| `plugin_add` | No | `slug`, `version?` | Add a WordPress.org plugin to `loopress.json`, or change its pinned version, plus the plugins it requires (local file only) |
| `plugin_push` | Yes | `env?`, `force?`, `prune?`, `confirmation?` | Install WordPress.org plugins to match `loopress.json` (active state included), via Composer + WPackagist |
| `plugin_pull` | No | `env?`, `overwrite?`, `plugins?` | Refresh the tracked plugins from WordPress into `loopress.json`, pinned to their live versions; other installed plugins are reported as `untracked` unless named in `plugins` |
| `plugin_rollback` | Yes | `env?`, `list?`, `overwrite?`, `to?`, `force?`, `confirmation?` | Restore plugin versions and active state to the snapshot saved automatically before an earlier `plugin_push` (`list` shows what's available, `force` allows a downgrade) |
| `plugin_status` | No | `env?` | Compare the plugins on WordPress against `loopress.json` and report drift |
| `plugin_audit` | No | none | Check `loopress.json` plugins for known vulnerabilities and health issues |
| `plugin_outdated` | No | none | Compare `loopress.json` plugins to the latest WordPress.org versions |
| `plugin_update` | No | `slugs?`, `cap?` | Rewrite `loopress.json` plugin versions to the latest WordPress.org releases (`cap`: `minor` or `patch`), local file only |
| `theme_add` | No | `slug`, `version?` | Add a WordPress.org theme to `loopress.json`, or change its pinned version (local file only) |
| `theme_version_push` | Yes | `env?`, `force?`, `confirmation?` | Install WordPress.org themes to match `loopress.json` (never switches the active theme) |
| `theme_push` | Yes | `env?`, `force?`, `confirmation?` | Push everything theme related: versions, then templates and parts (skipped without a template, part or CSS directory), then Global Styles (activates the Loopress child when `activateChildTheme` is true) |
| `theme_version_rollback` | Yes | `env?`, `list?`, `overwrite?`, `to?`, `force?`, `confirmation?` | Restore theme versions to the snapshot saved automatically before an earlier `theme_version_push` (`list` shows what's available, `force` allows a downgrade) |
| `theme_version_pull` | No | `env?`, `overwrite?` | Pull installed themes from WordPress into `loopress.json`, pinned to their live versions |
| `theme_pull` | No | `env?`, `overwrite?` | Pull everything theme related: versions, then Global Styles |
| `theme_activate` | Yes | `stylesheet?`, `env?`, `confirmation?` | Activate a theme, the Loopress child theme by default (a child without settings of its own starts from its parent's theme mods and Global Styles) |
| `theme_status` | No | `env?` | Compare the themes on WordPress against `loopress.json` and report version drift |
| `theme_style_push` | Yes | `env?`, `path?`, `overwrite?`, `confirmation?` | Push the local Global Styles file to the active block theme's Site Editor > Styles on WordPress |
| `theme_style_pull` | No | `env?`, `overwrite?`, `path?` | Pull the active block theme's Global Styles customizations from WordPress into a local file |
| `theme_style_rollback` | Yes | `env?`, `path?`, `list?`, `overwrite?`, `to?`, `confirmation?` | Restore Global Styles to the snapshot saved automatically before an earlier `theme_style_push` (`list` shows what's available) |
| `composer_push` | Yes | `env?`, `force?`, `confirmation?` | Push the PHP libraries of `composer.json` and run Composer on WordPress to resolve and install them |
| `composer_pull` | No | `env?`, `overwrite?` | Pull `composer.json`/`composer.lock` from WordPress |
| `composer_rollback` | Yes | `env?`, `list?`, `overwrite?`, `to?`, `force?`, `confirmation?` | Restore the site's `composer.json` to the snapshot saved automatically before an earlier `composer_push` and run Composer (`list` shows what's available, `force` allows a downgrade) |
| `push` | Yes | `env?`, `only?`, `skip?`, `overwrite?`, `skipUnsupported?`, `confirmation?` | Push every local resource to WordPress in one run (`lps push`), or only some of them (`only`, `skip`). Skips what the project does not use, and on Loopress Light what needs Full; refuses before pushing anything when the project uses something the site cannot hold, unless `skipUnsupported` skips it with a warning. |
| `pull` | No | `env?`, `overwrite?`, `skipUnsupported?` | Pull every resource from WordPress into local files in one run (`lps pull`). On Loopress Light, Composer is always skipped and the Full-only resources the project does not use are skipped. |
| `promote` | Yes | `from`, `to`, `overwrite?`, `skipUnsupported?`, `confirmation?` | Pull every tracked resource from `from`, then push it to `to` (`lps promote`) |
| `content_copy` | Yes | `from`, `skipUnsupported?`, `confirmation?` | Replace the local environment's posts, pages and terms with `from`'s, then push the project to local (`lps content copy`) |
| `status` | No | `env?` | Show which project and environment the other tools will target |
| `diff` | No | `env?`, `against?`, `only?`, `skip?`, `skipUnsupported?` | Show what differs between local tracked files and a WordPress environment, or between two environments |
| `doctor` | No | `env?` | Diagnose connectivity, plugin, credential and hook problems for the targeted environment |
| `smoke` | No | `env?` | Request the home page and every Loopress page, fail on a 5xx, a critical error or a hook runtime error |
| `validate` | No | none | Check local tracked files are well formed and push-ready, without contacting WordPress |

`env` picks the environment for that call, instead of the project's default (`local`, or its only one). `path` overrides the directory
configured in `loopress.json` for that feature. `type` (ACF) is an optional
array that scopes the operation to specific object types, matching the CLI's `--type` flag. `diff`'s `only`/`skip` are optional arrays of resource names
(`snippet`, `form`, `acf`, `route`, `hook`, `template`, `part`, `page`, `menu`, `cpt`, `taxonomy`, `meta`, `role`, `pattern`, `option`,
`theme-style`, `composer`) and `against`
compares two environments instead of an environment against local files. Each `_rollback` tool
restores the snapshot its resource's `_push` tool saved automatically right before the last real
push; `list: true` shows what's available (id, timestamp, environment) instead of rolling back,
and `to` picks an older snapshot than the most recent one.

## Deliberately not exposed

These CLI commands have no tool, on purpose:

- Interactive or credential commands: `init`, `login`, `logout`, `project config`, `project export`, `project list`, `project switch`, `project rm`, `project rotate`, `project link`, `telemetry enable`, `telemetry disable`. They prompt, or handle credentials and cloud state, which the server never touches.
- Long-running or developer-only commands: `dev` (watch mode) and `sentry-test`.
- `composer init`, a one-time scaffold best run by hand.
- `eject`, which generates a standalone plugin from the project, best run by hand.
- Per-resource `<resource> diff` commands, covered by the single `diff` tool and its `only` list.

## Confirmation handshake

Every mutating tool (anything that reaches a real WordPress site) requires two calls:

1. **Call without `confirmation`**: runs `lps ... --dry-run`, returns the dry run plus a
   single-use `confirmation` (UUID, expires after 5 minutes, capped at 100 pending confirmations
   process-wide). Most push dry runs list each item they write under `changes`, as created,
   changed or unchanged against the site (not the plugin, theme version, composer and app
   pushes, whose dry runs have their own shape).
2. **Call again with that `confirmation`**: re-runs that same `--dry-run` once more against the
   frozen copy taken at dry run time; if it reports anything different from the original dry run
   (e.g. a rollback's `drift` field has changed because something else touched the environment
   since), the call is refused (`STALE_PREVIEW`) instead of applying against stale data, call
   again without `confirmation` for a fresh dry run. Otherwise it runs the real command, using the
   args and local files captured at dry run time, not whatever the second call resends or whatever
   is on disk by then, so those two inputs can never drift from what the dry run showed.

Mutating tools never touch an environment of type `production` (`PRODUCTION_BLOCKED`): run those
changes with `lps`, where they are confirmed interactively. When `env` is omitted, the dry run
first resolves the default environment (`lps status`) and pins it as `--env <name>`, so the
production refusal also covers an implicit target, and the confirmed call applies to the
environment that the dry run showed even if the configuration changes in between.

There is no way to skip the dry run and apply in one call: no tool schema exposes a flag for it. A `path` argument, or a resource directory of `loopress.json`, that resolves outside the working directory (symlinks followed) is refused at the dry run, since the private copy cannot hold it: run that change with `lps`. One residual gap: the revalidation dry-run and
the real apply are still two separate requests, not one atomic check-and-write, so a WordPress
change landing in that narrow window between them (rather than during the, typically much longer,
dry-run-to-confirm window the revalidation above guards) can still be overwritten. Closing that
fully needs a conditional write (an ETag/revision precondition on the underlying PUT/POST, enforced
by WordPress itself), a materially larger change to the CLI's own HTTP client shared by every
resource push, tracked separately (loopress#234).

## Resource

`loopress://project/config`, the raw contents of `loopress.json` in the current directory. Returns
`{"error": {"name": "NO_PROJECT_CONFIG", "message": "..."}}` if the file doesn't exist.

## Errors

Tool results set `isError: true` with a JSON payload `{"error": {"name", "message"}}`. Error names:

| Name | Meaning |
|------|---------|
| `TIMEOUT` | The underlying `lps` command exceeded its timeout (120s by default, 600s for `push` / `pull` / `promote` / `content_copy`, 620s for `composer_push` / `plugin_push` / `theme_push` / `theme_version_push` and their `_rollback`) |
| `ExecError` | The `lps` process failed for another reason than a timeout |
| `INVALID_CONFIRM_TOKEN` | Unknown, already-used, or wrong-tool `confirmation` |
| `CONFIRM_TOKEN_EXPIRED` | `confirmation` older than 5 minutes |
| `STALE_PREVIEW` | The environment changed since the dry run; call again without `confirmation` for a fresh one |
| `PRODUCTION_BLOCKED` | The call targets the `production` environment, explicitly or as the default one; run it with `lps` instead |
| `UNRESOLVED_ENVIRONMENT` | `env` was omitted and the project has no default environment (no `local`, several others); pass `env` |
| `NO_PROJECT_CONFIG` | No `loopress.json` in the current directory (resource only) |

## Environment variables

| Variable | Description |
|----------|--------------|
| `LPS_BIN` | Overrides the CLI invoked (default: the installed `@loopress/cli`, else `lps` on `PATH`). A `.js`/`.mjs`/`.cjs` path (e.g. `cli/bin/dev.js`) runs under the current Node, anything else is spawned as is. |

## Development

```bash
pnpm install   # workspace root
pnpm dev       # runs the server with tsx against src/server.ts
pnpm build     # compiles to dist/
pnpm test      # vitest
pnpm lint
```
