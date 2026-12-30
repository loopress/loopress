---
title: MCP Server
description: Connect an AI agent to your WordPress site with the Loopress MCP server.
---

`@loopress/mcp` is an [MCP](https://modelcontextprotocol.io/) server that exposes Loopress CLI operations as tool calls, so an AI agent (Claude Code, Claude Desktop, or any MCP client) can pull and push snippets, REST routes, hooks, ACF objects, forms, nav menus, custom post types, taxonomies, post meta, roles, block patterns, options, Global Styles, plugins, themes and Composer dependencies on a WordPress site (plus push, list and diff pages and block templates and parts, which don't support pull, and deploy single-page apps), one resource at a time or all at once, and check project status. It ships as the `lps-mcp` binary.

It doesn't reimplement any sync logic: every tool runs the [CLI](/cli/) installed alongside it (both installed globally with `npm install -g`), falling back to the `lps` binary on your `PATH`.

## Requirements

- [The Loopress CLI](/getting-started/) installed and on `PATH`
- A `loopress.json` already set up in the directory your MCP client will launch the server from (`lps init`), since tools resolve paths the same way `lps` does when run by hand
- WordPress authentication already done via the CLI (`lps project config`). The MCP server never handles auth itself, it only calls `lps`, which reads the stored Application Password.

## Installation

```bash
npm install -g @loopress/mcp
```

Then point your MCP client at the `lps-mcp` binary. In Claude Code:

```bash
claude mcp add loopress -- lps-mcp
```

In a JSON-based client config (Claude Desktop and similar):

```json
{
  "mcpServers": {
    "loopress": {
      "command": "lps-mcp"
    }
  }
}
```

On Windows, npm installs `lps-mcp` as a `.cmd` shim, so launch it through `cmd`: `claude mcp add loopress -- cmd /c lps-mcp`, or `"command": "cmd", "args": ["/c", "lps-mcp"]` in a JSON config.

The server communicates over stdio from the directory your client launches it in, and takes no arguments of its own.

When an agent connects, the server tells it what a Loopress project is and links the documentation page of each file format (hooks, API routes, ACF and the others). An agent asked for a feature then writes a Loopress hook, not plain WordPress code that push would refuse.

## Tools

| Tool | Mutating | Description |
|------|----------|-------------|
| `snippet_push` | Yes | Push local snippet files to WordPress (site snippets absent locally are kept and named, `prune` deletes them) |
| `snippet_pull` | No | Pull snippets from WordPress into local files |
| `snippet_list` | No | List snippets currently on WordPress |
| `snippet_rm` | Yes | Remove one snippet from WordPress by id |
| `snippet_rollback` | Yes | Restore snippets to the snapshot saved automatically before an earlier `snippet_push` (`list` shows what's available) |
| `route_push` | Yes | Push local REST route files to WordPress (also removes server-side files absent locally, `noPrune` keeps them) |
| `route_pull` | No | Pull REST route files from WordPress |
| `route_list` | No | List REST route files currently on WordPress (flags each route `public` when it needs no authentication) |
| `route_rm` | Yes | Remove one REST route file from WordPress |
| `route_rollback` | Yes | Restore REST route files to the snapshot saved automatically before an earlier `route_push`, deleting what that push added (`list` shows what's available) |
| `hook_push` | Yes | Push local hook files to WordPress (also removes server-side files absent locally, `noPrune` keeps them) |
| `hook_pull` | No | Pull hook files from WordPress |
| `hook_list` | No | List hook files (WordPress actions, filters, and cron jobs) currently on WordPress |
| `hook_rm` | Yes | Remove one hook file (action, filter, cron) from WordPress |
| `hook_rollback` | Yes | Restore hook files to the snapshot saved automatically before an earlier `hook_push`, deleting what that push added (`list` shows what's available) |
| `block_push` | Yes | Push local dynamic blocks (`blocks/<slug>/` folders) to WordPress |
| `block_pull` | No | Pull dynamic blocks from WordPress |
| `block_list` | No | List the dynamic blocks Loopress registers, with their load and render errors |
| `block_rm` | Yes | Remove one dynamic block from WordPress |
| `block_rollback` | Yes | Restore dynamic blocks to the snapshot saved automatically before an earlier `block_push` (`list` shows what's available) |
| `page_push` | Yes | Push local static HTML pages to WordPress, or only one (`slug`) |
| `page_list` | No | List the pages managed by Loopress on WordPress |
| `page_rm` | Yes | Move a page to the WordPress trash and delete its local file |
| `page_rollback` | Yes | Restore pages to the snapshot saved automatically before an earlier `page_push` (`list` shows what's available) |
| `theme_child_push` | Yes | Push local block templates, parts and theme CSS as the files of the Loopress child theme |
| `theme_child_list` | No | Show the Loopress child theme: active or not, its templates and parts, and Site Editor edits |
| `theme_child_rollback` | Yes | Restore the Loopress child theme to the snapshot saved automatically before an earlier `theme_child_push`, removing what that push added (`list` shows what's available) |
| `app_push` | Yes | Build and push single-page app bundles to WordPress |
| `app_pull` | No | Pull single-page app bundles from WordPress into local files |
| `app_list` | No | List single-page apps currently deployed to WordPress |
| `app_rm` | Yes | Remove a single-page app from WordPress |
| `app_rollback` | Yes | Restore app builds to the snapshot saved before an earlier `app_push` |
| `acf_push` | Yes | Push local ACF field groups, post types, taxonomies and options pages to WordPress |
| `acf_pull` | No | Pull ACF objects from WordPress into local files |
| `acf_list` | No | List ACF objects currently on WordPress |
| `acf_rollback` | Yes | Restore ACF objects to the snapshot saved automatically before an earlier `acf_push` (`list` shows what's available) |
| `menu_push` | Yes | Push local nav menus and the active theme menu locations to WordPress |
| `menu_pull` | No | Pull nav menus and the active theme menu locations from WordPress into local files |
| `menu_list` | No | List nav menus and the active theme menu locations currently on WordPress |
| `menu_rollback` | Yes | Restore nav menus and menu locations to the snapshot saved automatically before an earlier `menu_push` (`list` shows what's available) |
| `cpt_push` | Yes | Push local `cpt/<slug>.json` custom post types to WordPress (create or update only) |
| `cpt_pull` | No | Pull the custom post types Loopress manages into `cpt/<slug>.json` files |
| `cpt_list` | No | List the post types registered on WordPress and where each comes from |
| `cpt_rm` | Yes | Stop registering a Loopress custom post type (its posts stay in the database, hidden) |
| `cpt_rollback` | Yes | Restore custom post types to the snapshot saved automatically before an earlier `cpt_push` (`list` shows what's available) |
| `taxonomy_push` | Yes | Push local `taxonomies/<slug>.json` taxonomies to WordPress (create or update only, never their terms) |
| `taxonomy_pull` | No | Pull the taxonomies Loopress manages into `taxonomies/<slug>.json` files |
| `taxonomy_list` | No | List the taxonomies registered on WordPress, where each comes from and the post types it attaches to |
| `taxonomy_rm` | Yes | Stop registering a Loopress taxonomy (its terms stay in the database, hidden) |
| `taxonomy_rollback` | Yes | Restore taxonomies to the snapshot saved automatically before an earlier `taxonomy_push` (`list` shows what's available) |
| `meta_push` | Yes | Push local `meta/<post-type>.json` meta keys to WordPress (create or update only, never their values) |
| `meta_pull` | No | Pull the post meta keys Loopress manages into `meta/<post-type>.json` files |
| `meta_list` | No | List the meta keys registered for each post type on WordPress, and whether Loopress declares them |
| `meta_rm` | Yes | Stop registering the Loopress meta keys of one post type (their values stay in the database) |
| `meta_rollback` | Yes | Restore post meta keys to the snapshot saved automatically before an earlier `meta_push` (`list` shows what's available) |
| `role_push` | Yes | Push local `roles/<slug>.json` roles to WordPress (create or update only, never changes which users have them) |
| `role_pull` | No | Pull the roles Loopress manages into `roles/<slug>.json` files |
| `role_list` | No | List the user roles on WordPress, where each comes from and how many users have it |
| `role_rm` | Yes | Stop registering a Loopress role (its users keep it, with no capability) |
| `role_rollback` | Yes | Restore roles to the snapshot saved automatically before an earlier `role_push` (`list` shows what's available) |
| `pattern_push` | Yes | Push local `patterns/<slug>.html` block patterns to WordPress, registered as `loopress/<slug>` (create or update only) |
| `pattern_pull` | No | Pull the block patterns Loopress manages into `patterns/<slug>.html` files |
| `pattern_list` | No | List the block patterns registered by Loopress, the theme and plugins |
| `pattern_rm` | Yes | Stop registering a Loopress block pattern (references to it render nothing) |
| `pattern_rollback` | Yes | Restore block patterns to the snapshot saved automatically before an earlier `pattern_push` (`list` shows what's available) |
| `option_push` | Yes | Push locally tracked, non-readonly options to WordPress |
| `option_pull` | No | Refresh locally tracked options from WordPress |
| `option_list` | No | List WordPress option names and autoload flags currently on the site (names only, never values) |
| `option_add` | No | Fetch a WordPress option by name and start tracking it locally |
| `option_rm` | Yes | Stop tracking an option locally and delete it from WordPress (`localOnly` skips the delete) |
| `option_rollback` | Yes | Restore tracked options to the snapshot saved automatically before an earlier `option_push` (`list` shows what's available) |
| `form_push` | Yes | Push local form files to WordPress |
| `form_pull` | No | Pull forms from WordPress into local files |
| `form_list` | No | List forms currently on WordPress |
| `form_rollback` | Yes | Restore forms to the snapshot saved automatically before an earlier `form_push` (`list` shows what's available) |
| `plugin_add` | No | Add a WordPress.org plugin to `loopress.json`, or change its pinned version, plus the plugins it requires (local file only) |
| `plugin_push` | Yes | Install WordPress.org plugins to match `loopress.json` (active state included), via Composer + WPackagist |
| `plugin_pull` | No | Refresh the tracked plugins from WordPress into `loopress.json`, pinned to their live versions; other installed plugins are reported as `untracked` unless named in `plugins` |
| `plugin_rollback` | Yes | Restore plugin versions and active state to the snapshot saved automatically before an earlier `plugin_push` (`list` shows what's available, `force` allows a downgrade) |
| `plugin_status` | No | Compare the plugins on WordPress against `loopress.json` and report drift |
| `plugin_audit` | No | Check `loopress.json` plugins for known vulnerabilities and health issues |
| `plugin_outdated` | No | Compare `loopress.json` plugins to the latest WordPress.org versions (slug, current, latest, jump) |
| `plugin_update` | No | Rewrite `loopress.json` plugin versions to the latest WordPress.org releases, all or the named `slugs`, `cap` (`minor`, `patch`) bounding the jump (local file only) |
| `theme_add` | No | Add a WordPress.org theme to `loopress.json`, or change its pinned version (local file only) |
| `theme_version_push` | Yes | Install WordPress.org themes to match `loopress.json` (never switches the active theme) |
| `theme_push` | Yes | Push everything theme related: versions, then templates and parts (skipped without a template, part or CSS directory), then Global Styles (activates the Loopress child when `activateChildTheme` is true) |
| `theme_version_rollback` | Yes | Restore theme versions to the snapshot saved automatically before an earlier `theme_version_push` (`list` shows what's available, `force` allows a downgrade) |
| `theme_version_pull` | No | Pull installed themes from WordPress into `loopress.json`, pinned to their live versions |
| `theme_pull` | No | Pull everything theme related: versions, then Global Styles |
| `theme_activate` | Yes | Activate a theme, the Loopress child theme by default (a child without settings of its own starts from its parent's theme mods and Global Styles) |
| `theme_status` | No | Compare the themes on WordPress against `loopress.json` and report version drift |
| `theme_style_push` | Yes | Push the local Global Styles file to the active block theme's Site Editor > Styles on WordPress |
| `theme_style_pull` | No | Pull the active block theme's Global Styles customizations from WordPress into a local file |
| `theme_style_rollback` | Yes | Restore Global Styles to the snapshot saved automatically before an earlier `theme_style_push` (`list` shows what's available) |
| `composer_push` | Yes | Push the PHP libraries of `composer.json` and run Composer on WordPress to resolve and install them |
| `composer_pull` | No | Pull `composer.json`/`composer.lock` from WordPress |
| `composer_rollback` | Yes | Restore the site's `composer.json` to the snapshot saved automatically before an earlier `composer_push` and run Composer (`list` shows what's available, `force` allows a downgrade) |
| `push` | Yes | Push every local resource to WordPress in one run, like `lps push`, or only some of them (`only`, `skip`). Skips what the project does not use, and on Loopress Light what needs Full; refuses before pushing anything when the project uses something the site cannot hold. |
| `pull` | No | Pull every resource from WordPress into local files in one run, like `lps pull`. On Loopress Light, Composer is always skipped and the Full-only resources the project does not use are skipped. |
| `content_copy` | Yes | Replace the local environment's posts, pages and terms with those of `from`, then push the project to local, like `lps content copy` |
| `status` | No | Show which project and environment the other tools will target |
| `diff` | No | Show what differs between local tracked files and a WordPress environment, or between two environments (`against`) |
| `doctor` | No | Diagnose connectivity, plugin, credential and hook problems for the targeted environment |
| `logs` | No | Coming soon: read the end of the [PHP log](/cli/logs/). Lines can hold personal data and reach the model's provider: prefer a local or staging site |
| `performance` | No | Coming soon: show what costs the most: endpoints, code with its file and line, repeated SQL queries, errors. See [Debug a slow or broken site](/cli/performance/) |
| `smoke` | No | Request the home page and every Loopress page of the environment, fail on a 5xx, a WordPress critical error or a hook runtime error |
| `measure` | No | Coming soon: time a REST route on demand, see [`lps measure`](/cli/measure/). Takes `route` and an optional `count`. Sends 5 requests by default, and any side effect of the route happens each time |
| `validate` | No | Check local tracked files are well formed and push-ready, without contacting WordPress |

An input a tool does not have is refused, and so is a value that starts with `-`, which the CLI would read as a flag. The searched texts are the exception: `grep` of `logs` and `endpoint` of `performance` may start with one.

Every tool that talks to one WordPress environment accepts an optional `env` to target it instead of the project's default one (`local`, or its only environment). The exceptions take no `env`: `plugin_add`, `plugin_update` and `theme_add` only edit `loopress.json`, `plugin_audit`, `plugin_outdated` and `validate` never contact WordPress, and `content_copy` takes `from` and always writes to `local`. The `_push`, `_pull` and `_rollback` tools that sync files also accept an optional `path` to override the directory configured in `loopress.json`; the `_list` tools only take `env`. `push`, `pull`, `diff` and `content_copy` take an optional `skipUnsupported` boolean, the CLI's `--skip-unsupported`: what the project uses but the site can't hold is skipped and reported instead of failing. The ACF tools take an optional `type` array to scope the operation, mirroring the CLI's `--type` flag. `diff` also takes optional `only`/`skip` resource-name arrays (the same names as `lps diff --only`, including `template`, `part` and `page`, which replace the removed `page_diff` and `theme_child_diff` tools) and an `against` environment name to compare two environments instead of an environment against local files. A `diff` that could not read a side is an error (`INCONCLUSIVE_DIFF`) that names the resources it could not compare. Push tools that check for [changes made outside Loopress](/concepts/#changes-made-outside-loopress) (`push`, `page_push` and every resource with a `_rollback` tool) take an optional `overwrite` boolean, the CLI's `--overwrite`: without it, a confirmed push over such a change fails and names what it would overwrite. Every `_pull` tool, and `pull`, takes an optional `overwrite` boolean, the CLI's `--overwrite`: without it, a pull over files with uncommitted changes in a Git repository, or over any existing file it would change or delete outside one, fails and names them. Each `_rollback` tool restores the snapshot its resource's `_push` tool saved automatically right before the last real push; pass `list: true` to see what's available instead (id, timestamp, environment) or `to` to pick an older one. The dry run result's `drift` field reports whether the environment changed since that push, and if it changes again between the dry run and the confirmed call, the confirmed call is refused rather than applied, the same staleness check every other mutating tool's confirmation handshake now does.

## Deliberately not exposed

These CLI commands have no tool, on purpose:

- `eject`, which generates a standalone plugin from the project, best run by hand.
- Interactive or credential commands (`init`, `login`, `logout`, `project config` and the other `project` commands, `telemetry`), long-running ones (`dev`, `sentry-test`), `composer init`, and the per-resource `diff` commands covered by the single `diff` tool.

## Confirming changes

Every mutating tool requires two calls before it touches WordPress:

1. **Call without `confirmation`**: takes a private copy of the working directory, runs a dry run against it, and returns a single-use `confirmation` (expires after 5 minutes) instead of making any change. Most push dry runs list each item they write under `changes`, as created, changed or unchanged against the site (see [dry runs](/cli/common-flags/#dry-runs)), so the agent can tell you what will change. The plugin, theme version and composer pushes don't: their dry run has its own shape. The answer also names the `environment` and its `url`, and lists under `warnings` what the CLI warned about, for example a change made on the site outside Loopress. A warning never makes the confirmation stale.
2. **Call again with that `confirmation`**: re-runs that same dry-run once more, from the same private copy, right before applying. If it now reports anything different, meaning the environment changed since the dry run, or if the environment's URL is no longer the one the dry run named, the call is refused instead of applying against stale data; call again without a `confirmation` for a fresh dry run. Otherwise it applies from that same copy, so a file edited on disk between the two calls cannot change what gets pushed either.

The second dry run only catches what a dry run lists. An item already listed as `changed` and edited again is caught through its `site` fingerprint, which needs a CLI as recent as the MCP server. The child theme, Composer, plugin and theme version pushes have no fingerprint, and the files a hook or route push deletes are listed by name only: a new edit of one of those on the site goes unnoticed, and with `overwrite` it is overwritten or deleted.

The applied result and an error carry `warnings` too: why each item failed, a file left out, a rollback snapshot that could not be saved. So do the other tools, next to their result. One that returns a list answers `{result, warnings}` only when there are warnings, and the list itself otherwise. A stale preview refusal carries the warnings of its second dry run too.

A push that stops partway is not rolled back. For most resources the answer then carries `partialPush` next to the error, with the ids `written`, the ids that `failed` and the `restorePoint` to pass as `to` to the resource's `_rollback` tool (`null` when there is none). Some pushes (`push`, `theme_push`, `app_push`) don't report it, so its absence does not mean that nothing changed. Make a new dry run to see what is left to push. After `app_push`, it lists an app whose files only partly reached the site as `changed` (`created` if it was never deployed), which `app_list` does not show. If the answer also has `writebackConflicts` or `writebackError`, the snapshot may not have reached the project: recover it from `writebackSnapshot` before rolling back. If a `_rollback` tool refuses because the project has grown too large to copy, run `lps <resource> rollback` with that id on the same environment. `app_rollback` can only put back a previous build that the snapshot holds a copy of, see the [size limit](/apps/#lps-app-push).

This handshake can't be skipped, so a real change is never pushed without a dry run and a confirmation first. The agent makes both calls itself: a human sees the dry run only if the MCP client shows it to them or asks for approval. Mutating tools also refuse an environment of type `production` outright (the type set in `lps project config`, whatever the environment is called), run those changes with `lps`, where they are confirmed interactively. When `env` is omitted, the dry run resolves the default environment and pins it, so this refusal covers the default environment too, and the confirmed call applies to the environment that the dry run showed even if the configuration changes in between. A `path` that resolves outside the working directory (symlinks followed), or a `loopress.json` that maps `rootDir` or a resource directory outside it, is refused at the dry run, because the private copy cannot hold it: run that change with `lps`, where you confirm it. Pull tools refuse the same paths and directories outright, symlinks inside them included (the pull of one resource only checks what it writes), since a pull writes (and, for mirrored directories, deletes) local files: run that pull with `lps`. One known gap: the revalidation dry-run and the real apply are still two separate requests rather than one atomic check-and-write, so a WordPress change landing in that (much narrower) window can still be overwritten, closing that fully needs a conditional write enforced by WordPress itself, tracked separately.

`push`, `plugin_push`, `composer_push`, `theme_push` and `theme_version_push` can uninstall what you removed from `loopress.json` or `composer.json`. As in the other tools, the confirmation is the approval (they pass the CLI's `--yes`). The dry run lists them under `removed`, with one sentence under `warnings` naming them. For Composer, these are the requirements dropped from `composer.json`, not the resolved result: a dropped library stays if another one requires it, and a dependency only it needed is uninstalled without being named. A changed version constraint can remove a dependency too, with `removed` empty and no warning. The server asks the agent to tell you and get your agreement before it confirms, unless you asked for that removal. The agent makes both calls, so this prevents an accident: it does not prove that a human agreed.

## Project config resource

The server also exposes `loopress://project/config` as a resource: the raw contents of `loopress.json` in the current directory, for an agent to inspect without shelling out itself.
