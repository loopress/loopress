---
title: Global Commands
description: Reference for the commands that run every tracked resource at once (status, pull, push, diff, content copy, validate and dev).
---

Each resource has its own `pull`/`push`/`diff` commands. The commands on this page run them all at once, across every resource your project tracks.

| Command | What it does |
|---------|--------------|
| [`lps status`](#lps-status) | Show which project and environment commands will target |
| [`lps pull`](#lps-pull) | Pull every resource from WordPress |
| [`lps push`](#lps-push) | Push every resource to WordPress |
| [`lps diff`](#lps-diff) | Compare local files with an environment, or two environments |
| [`lps content copy`](#lps-content-copy) | Replace the local site's content with an environment's |
| [`lps validate`](#lps-validate) | Check local files are push-ready, without contacting WordPress |
| [`lps dev`](#lps-dev) | Watch files and push each change to the `local` environment |

All of them accept the [common flags](/cli/common-flags/#common-flags) where they apply.

## What each command covers

Not every resource takes part in every command. This is the one place that lists what each resource supports: [rollback](/rollback/), the [WordPress plugin editions](/wordpress-plugin/#feature-comparison) and [leaving Loopress](/leaving-loopress/) link here instead of keeping their own list. A test (`cli/test/docs/capability-matrix.test.ts`) fails when this table and the CLI disagree.

- **Edition**: the plugin edition that provides the resource. Light is on WordPress.org, Full adds everything that deploys or installs code, see [Light vs Full](/wordpress-plugin/#feature-comparison).
- **`pull`, `push`, `diff`**: ✓ means the aggregate `lps pull`, `lps push` and `lps diff` cover it. A command name means the resource has its own command only, `no pull` means there is none.
- **`rollback`**: the resource's [`rollback`](/rollback/) command.
- **`dev`**: ✓ when [`lps dev`](#lps-dev) watches it.
- **Eject**: what [`lps eject`](/cli/eject/) does with it. `generated` is turned into plain WordPress code, `native` needs nothing (already plain WordPress data or files), `left out` is skipped with a note because it only runs under Loopress, `refused` makes the command stop, see [leaving Loopress](/leaving-loopress/) for what survives.

| Resource | Edition | `pull` | `push` | `diff` | `rollback` | `dev` | Eject |
|----------|:---:|:---:|:---:|:---:|:---|:---:|:---:|
| [ACF](/acf/) | Light | ✓ | ✓ | ✓ | `lps acf rollback` | | native |
| [Forms](/forms/) | Light | ✓ | ✓ | ✓ | `lps form rollback` | | native |
| [Menus](/menus/) | Light | ✓ | ✓ | ✓ | `lps menu rollback` | | native |
| [Custom post types](/custom-post-types/) | Light | ✓ | ✓ | ✓ | `lps cpt rollback` | | generated |
| [Taxonomies](/taxonomies/) | Light | ✓ | ✓ | ✓ | `lps taxonomy rollback` | | generated |
| [Post meta](/post-meta/) | Light | ✓ | ✓ | ✓ | `lps meta rollback` | | generated |
| [Roles](/roles/) | Light | ✓ | ✓ | ✓ | `lps role rollback` | | generated |
| [Options](/options/) | Light | ✓ | ✓ | ✓ | `lps option rollback` | | native |
| [Theme Styles](/themes/#global-styles) | Light | ✓ | ✓ | ✓ | `lps theme style rollback` | | native |
| [Snippets](/snippets/) | Full | ✓ | ✓ | ✓ | `lps snippet rollback` | ✓ | native |
| [REST routes](/routes/#commands) | Full | ✓ | ✓ | ✓ | `lps route rollback` | ✓ | refused |
| [Hooks](/hooks/) | Full | ✓ | ✓ | ✓ | `lps hook rollback` | ✓ | generated |
| [Dynamic blocks](/dynamic-blocks/) | Full | ✓ | ✓ | ✓ | `lps block rollback` | ✓ | generated |
| [Block patterns](/block-patterns/) | Full | ✓ | ✓ | ✓ | `lps pattern rollback` | | generated |
| [Templates and parts](/themes/#templates-and-parts) | Full | no pull | ✓ | ✓ | [`lps theme child rollback`](/themes/#behavior) | ✓ | native |
| [Theme CSS](/themes/#theme-css) | Full | no pull | ✓ | | [`lps theme child rollback`](/themes/#behavior) | ✓ | generated |
| [Pages](/pages/) | Full | no pull | ✓ | ✓ | [`lps page rollback`](/pages/#lps-page-rollback) | ✓ | generated |
| [Plugins](/plugins/) | Full | ✓ | ✓ | `lps plugin status` | [`lps plugin rollback`](/plugins/#commands) | ✓ | native |
| [Themes](/themes/) | Full | `lps theme pull` | `lps theme push` | `lps theme status` | [`lps theme version rollback`](/themes/#behavior) | | native |
| [Composer](/composer/cli/) | Full | ✓ | ✓ | ✓ | [`lps composer rollback`](/composer/cli/#lps-composer-rollback) | | refused |
| [Single-Page Apps](/apps/) | Full | `lps app pull` | ✓ | ✓ | [`lps app rollback`](/apps/#lps-app-rollback) | | left out |

Global Styles take part only once the project tracks them (a `*-global-styles.json` file, see [Theme Styles](/themes/#global-styles)) and only when the site's active theme is a block theme. Otherwise they're skipped with a one-line note. Templates, parts and CSS need a block theme too, but are not skipped on their own: on a classic theme, `lps push` refuses before writing anything when the project has some, unless you pass `--skip-unsupported`. `lps push` also needs the file of the active theme itself. Theme versions stay out of `lps push` and `lps pull`: installing or removing themes is [`lps theme push` / `lps theme pull`](/themes/#commands)'s call. Apps are part of `lps push` (built first, like [`lps app push`](/apps/#lps-app-push)) and `lps diff`, and are pulled with `lps app pull`.

## `lps status`

Show which project, environment and URL the next command will target, resolved the same way every command does (`--env`, then `loopress.json`'s `projectId`, then the active project), plus the CLI's config and data directories.

```bash
lps status
lps status --env staging
```

With `--json`, the result includes an `environment` field: the name of the environment that resolved, absent when none does (no project configured, or a project with several environments and none named `local`).

## `lps pull`

Pull every resource from WordPress into local files, in one run.

```bash
lps pull
lps pull --env staging
lps pull --dry-run
```

A pull never changes a file that has uncommitted changes in Git (modified, staged or untracked): when it would overwrite or delete one, it writes nothing, names the files and fails, and you commit or stash them, or pass `--overwrite` to replace them. A file the pull leaves as it is (one it keeps, or would rewrite with the same content) is no reason to stop: right after `lps init`, the uncommitted `loopress.json` does not stop `lps pull` unless the pull adds plugins to it. Without `--overwrite`, `--dry-run` lists the uncommitted files and refuses nothing. In `lps pull`, every resource is checked before the first one writes: when one would be refused, the run stops with nothing written and names the files of each refused resource. Outside a Git repository, or without `git`, nothing could bring a file back and nothing tells whether you edited it, so the pull refuses to change or delete any existing file under the pulled paths, names them, and passes with `--overwrite`. A file the pull creates, keeps or rewrites with the same content never stops it, so a first pull into an empty directory goes through. Every later pull that brings a change from the site needs `--overwrite` there: run `git init` to get an undo instead. `--dry-run` lists the existing files and refuses nothing.

```bash
lps pull --overwrite
```

Plugins are written to `loopress.json` and left out of the pulled `composer.json`, so the order of the two does not matter. ACF, forms and snippets are skipped, not failed, when the site lacks their plugin and the project has no directory for them. On Loopress Light, Composer is always skipped, and the Full-only resources (REST routes, hooks, patterns, snippets) are skipped the same way when the project has no directory for them, and fail when it does. A failing resource doesn't stop the others: the command reports each one, then exits non-zero with every failure's reason.

With `--skip-unsupported`, a resource the project uses but the site can't hold is reported `skipped` with its reason instead of failing, and the run exits `0`. Without it, the refusal ends with a hint to pass the flag. See [skipping what a site can't hold](#skipping-what-a-site-cant-hold).

## Skipping what a site can't hold

By default, a project that uses something the site can't hold (ACF inactive, no form or snippet plugin, a Full feature on Loopress Light) is refused: `lps push` pushes nothing, `lps pull` fails that resource. That is deliberate, since pushing the rest can leave a site that looks fine and is broken.

For a quick setup of a site that lacks some of it, pass `--skip-unsupported` to `lps push`, `lps pull`, or `lps diff`. Each such resource is reported as skipped with its reason (`ACF is not active, skipped (--skip-unsupported)`), skipping a resource does not set a failure exit code by itself, and a final warning lists every skipped resource with how to fix it. With `--json`, the entry has `status: "skipped"` and a `reason`. Nothing else changes: without the flag the behavior is the one above.

The commands of a single resource (`lps hook push`, `lps acf list`, `lps block pull`, ...) read the site the same way: on a site that can't hold the resource, they stop before any request with `Not supported by <environment>: <reason>. <fix>.`, instead of a raw 404. They have no `--skip-unsupported`, since there is nothing else to run.

The skipped resources may be needed by the others: a page that places a dynamic block, or code that calls a hook, won't work on the site until that resource is pushed. For a lasting, per-environment choice, hold the feature back with [`exclude`](/concepts/#holding-a-feature-back-from-an-environment) instead.

## `lps push`

Push every resource to WordPress, in dependency order: plugins and Composer first, then post types, taxonomies, post meta and roles (before ACF, whose location rules can target them), ACF, REST routes, hooks, forms, block patterns, templates and parts, Global Styles, single-page apps (built first, see [Apps](/apps/#lps-app-push)), pages, menus, options, and snippets last.

```bash
lps push
lps push --env staging --yes
lps push --dry-run
lps push --only acf,page
lps push --skip plugin --skip composer
lps push --skip-unsupported
```

`--only` and `--skip` take the singular resource ids below, comma-separated or repeated. `--only` narrows the run, `--skip` then removes from it, and the order stays the push order whatever order you wrote. A resource left out is reported `skipped` and never checked against the site, so it can't block the run (an unsupported or missing integration only matters for what you push). Ids: `plugin`, `composer`, `cpt`, `taxonomy`, `meta`, `role`, `acf`, `route`, `hook`, `block`, `form`, `pattern`, `template` (templates, parts and CSS), `theme-style`, `app`, `page`, `menu`, `option`, `snippet`.

`lps diff` and `lps dev` use the same singular ids, each for the resources it covers: `lps dev` takes `snippet`, `template`, `part`, `css`, `block`, `page`, `route`, `hook`, `plugin`, and `lps diff` takes the [resource names listed below](#lps-diff).

`plugin` push sends the plugins of `loopress.json` and `composer` push the libraries of `composer.json`, each leaving the other's packages on the site as they are. A `wpackagist-plugin/*` or `wpackagist-theme/*` entry in `composer.json` stops `lps push` before anything is pushed, with the block to paste in `loopress.json`.

A resource with no local files (no directory for it) is reported "not configured, skipped" instead of pushed empty: post types, taxonomies, post meta, roles, menus, options, REST routes, hooks, dynamic blocks and patterns, like pages, forms, ACF and snippets. Templates and parts are skipped when the project has no template, part or CSS directory, even with `"activateChildTheme": true`: the step would only write an empty child theme. Run `lps theme activate` to activate it anyway. A resource whose last file you deleted still runs when this machine's last push or pull saw something of it on the site, so the push can [name what it leaves in place](/concepts/#push-never-deletes-by-default). In a folder where nothing has files, the push ends with `Nothing to push here.` On Loopress Light, what needs Full (plugins, Composer, REST routes, hooks, patterns, templates and parts, pages, snippets) is skipped when the project doesn't use it. When it does, the push refuses before pushing anything and names each resource, dry run included.

Unlike `lps pull`, the push stops at the first resource that fails and lists the ones it didn't attempt: later resources depend on earlier ones (hooks use the packages Composer installs, pages need their templates), so pushing them anyway could leave the site half working. Fix the failure and run `lps push` again: what the first run already pushed is found unchanged and left alone for the resources that compare with the site (see below). Plugins and Composer are skipped, not failed, when the project doesn't manage them (no `plugins` in `loopress.json`, no `composer.json`). So are ACF, forms and snippets when the project has no directory for them (`acf/`, `forms/`, `snippets/`), on a real push and on `--dry-run` alike: a site without a form plugin no longer fails the preview. When the project does use one of them and the site can't hold it (ACF inactive, no form or snippet plugin, snippets on Loopress Light), the push refuses before pushing anything, and says which plugin to declare or activate. On Loopress Light, it says to install the plugin in wp-admin. A plugin `loopress.json` pins active doesn't count as missing on Full: the push's first step installs and activates it, so a fresh site (CI, a new staging) takes the whole project in one run. On `--dry-run`, nothing gets activated, so the steps that need that plugin are skipped instead of previewed.

A file a push cannot read (corrupted JSON, a menu with no `slug`, ...) is left out with one warning, whatever the resource. The rest of that resource is still pushed, then the command ends with a non-zero exit code naming the files it left out, and never prints `All <resource> pushed.`.

An item the site already holds as it is in your files is not written again: options, ACF objects, post types, taxonomies, post meta, roles, patterns, snippets, forms, pages, menus, menu locations and Global Styles compare each item with the site first, the same comparison as `lps diff`, and skip the unchanged ones. They are counted, not listed (`options: 12 unchanged`), and a push that wrote nothing saves no rollback snapshot, so [`rollback`](/rollback/) still undoes the last push that changed something. When every step found its items unchanged, `lps push` ends with `Nothing to push, everything is in sync.` Dynamic blocks skip their unchanged blocks too. A resource whose files cannot be compared is written as before. The `home` page is written on every push too, as its write also restores the front-page setting. REST routes and hooks leave out of their batch the files the site already holds (`hooks: 3 unchanged`), the child theme is not rewritten when every template, part and stylesheet matches the site, an app whose build the site already runs is neither uploaded nor committed, and Composer does not run when the site's `composer.json` and `composer.lock` match yours (`--force` still runs it). Plugins already skip the push when every pinned version is installed (`Everything is already clean.`).

`--overwrite` is passed on to every resource, see [changes made outside Loopress](/concepts/#changes-made-outside-loopress).

Files the environment excludes in `loopress.json` are left alone on it, never pushed, pruned or mirrored away, and the push lists them as held back, see [holding a feature back](/concepts/#holding-a-feature-back-from-an-environment).

Like every push, it never deletes what you don't have locally unless asked (except `routes/` and `hooks/`, which mirror the repo, and the explicit `--prune` of `plugin push` and `snippet push`) ([push never deletes by default](/concepts/#push-never-deletes-by-default)), asks for confirmation when the target is of type `production` and before uninstalling or pruning anything (`--yes` in CI), and saves snapshots that [`rollback`](/rollback/) can restore, for the resources that support it. Run `lps diff` or `lps push --dry-run` first to see what will change.

### Behind a page cache

A push does not empty a page cache (WP Super Cache, W3 Total Cache, a CDN). A pushed page is a normal WordPress post update, which cache plugins watch, but a hook, a menu, an option, a block or a stylesheet can stay invisible to visitors until the cached pages expire. Empty the cache after such a push, from the cache plugin or your host.

## `lps diff`

Show what differs between your local tracked files and a WordPress environment, or between two environments.

```bash
lps diff
lps diff --env staging
lps diff --env staging --against production
lps diff --only snippet --only acf
lps diff --skip composer
```

The child theme, plugins and themes are only compared on the site: `lps diff` reports what the site holds for them, not a comparison with your local files.

The messages are "The child theme is only compared on the site, see `lps diff --only template --only part`." and "Plugins are only compared on the site." (or "Themes"): they mean the resource has no local side to compare, not that something failed. A `[PATH]` argument limits the comparison to local files, so it cannot be combined with `--against`: `lps diff` then fails with "A [PATH] argument cannot be combined with --against: --against compares two environments, not local files." Drop the path, or filter with `--only`.

A resource your project does not use (no `composer.json`, no `menus/` directory, and so on) is reported as `not configured, skipped`, like `lps push` does, and is never drift: what the site holds for it is not compared. Deleting a resource's last file does not make it unused: it is still compared as long as the site holds something Loopress put there (for snippets, forms, nav menus and ACF, something this machine pushed or pulled). Compared with `--against`, nothing is skipped this way. `composer.json` is compared without its `wpackagist-*` entries, like `lps pull` writes it.

| Flag | Description |
|------|-------------|
| `--against <env>` | Compare the target environment with this second environment instead of local files |
| `--only <resources>` | Only compare these resources. Comma-separated or repeated |
| `--skip <resources>` | Compare every resource except these. Comma-separated or repeated |
| `--skip-unsupported` | Skip, instead of reporting it as failed with the reason (`Not supported by <site>: ...`), a resource the project uses but a site can't hold, see [below](#skipping-what-a-site-cant-hold) |

Resource names: `snippet`, `form`, `acf`, `route`, `hook`, `page`, `template`, `part`, `menu`, `cpt`, `taxonomy`, `meta`, `role`, `pattern`, `option`, `theme-style`, `composer`, `app`.

The exit code makes it a CI drift gate: `0` in sync, `1` on drift, `2` when a resource could not be compared. A resource the project doesn't use (no `acf/`, `forms/` or `snippets/` directory, no Global Styles file) is reported as skipped, not as a failure, when the site lacks its plugin, runs a classic theme, or runs Loopress Light for a feature of Full. A project that uses only what Light holds exits `0` on it. Every feature also has its own `diff` subcommand (`lps snippet diff`, `lps acf diff`, ...) with the same `--against` flag and exit codes.

Against local files, what the environment [excludes](/concepts/#holding-a-feature-back-from-an-environment) in `loopress.json` is left out of the comparison and listed in a separate "held back" group (`heldBack` per resource in `--json`), so a feature held back from production doesn't trip the drift gate.

## `lps content copy`

Code goes up, content comes down. Your configuration is versioned and pushed from local to production, while posts, pages and terms belong to production. `lps content copy` copies them into your local site so you can work on templates against real content:

```bash
lps content copy production
lps content copy staging --dry-run
lps content copy production --skip-unsupported
```

It is not a `pull`: nothing is written to your project files. It replaces the posts of every public post type (posts, pages, products, ...) and the terms of every public taxonomy on the `local` environment, always the target, with the source's, IDs unchanged, activates locally the theme and plugins active on the source, then runs `lps push` to the local site so your tracked configuration (menus, ACF, snippets, templates...) wins over the source's. The local content is **deleted** first, so it asks for confirmation (`--yes` to skip it).

- If the project uses what the local site can't hold (a snippet plugin that is not active there, a Full resource on Light), the command stops before touching the local content, with the same message as `lps push`, once the plugins active on the source are activated. `--skip-unsupported` leaves those resources out of the push and warns about them, like `lps push --skip-unsupported`. `--dry-run` skips this check, so a dry run can succeed where the real copy would stop.
- Theme and plugins are only activated, never installed. One active on the source but missing locally is reported, declare it in `loopress.json`. When the source runs the Loopress child theme, its parent is activated first and the child once the push has written it.
- The site logo and site icon follow the content: the local site points at the source's, served like any other media. A tracked `site_logo` or `site_icon` option keeps the repo's value. A source running a Loopress plugin older than this copy does not send them, and the local ones stay.
- Media are not downloaded: an image missing locally is served from the source site's uploads URL. Files you upload locally keep their local URL.
- A local row whose ID is also used by an incoming post or term is replaced, whatever its type. Tracked configuration (ACF, menus, snippets, templates...) comes back with the push that follows. Anything else that only exists locally, a test order for example, is lost.
- The source is read in full before the local content is deleted, so a failing source leaves it as it was. If the copy stops while writing, run it again. A source that is the same site as `local` is refused.
- Users, comments and orders are never copied. Every imported post is attributed to the local user running the command.
- The source URL is rewritten to the local one in content and meta, including serialized values. JSON-escaped URLs (some page builders store them that way) are left as they are.
- The plugin refuses the import on any site whose [environment type](https://developer.wordpress.org/reference/functions/wp_get_environment_type/) is not `local`. LocalWP sets it, elsewhere add `define('WP_ENVIRONMENT_TYPE', 'local');` to `wp-config.php`.

The content copy only goes down: there is no `lps content push`. The one exception is `lps page push`, which sends each page's HTML to WordPress. Adopting an existing same-slug page that Loopress does not manage, with `--overwrite`, clears its `post_content` (the previous content is kept as a revision).

## `lps validate`

Check that local tracked files are well formed and push-ready, without contacting WordPress. Exits `1` when it finds a problem, so it fits a pre-commit hook or the first step of a CI job. Hook and REST route files get the same checks as push (file name, `declare(strict_types=1);` exactly once, no code outside the class), so those problems surface before push. It also warns, without failing, about a hook file that uses `#[Action]`, `#[Filter]` or `#[Cron]` without importing it (nothing in it would run), about a `#[Filter]` method that returns nothing (WordPress would lose the value), about a REST route method that does not say who can call it (only administrators can) and about an unknown key in `loopress.json`. An unknown key in an option or role file (`readonyl`) is a problem, and `push` leaves that file out: `$schema` and `revision` are accepted, except in a built-in role file (`roles/editor.json`), which only takes `grant`. An argument `register_post_type()` or `register_taxonomy()` doesn't have, and a form key close to `fields` or `settings`, are only warned about, by `validate` and `push`, since plugins read keys of their own. The server still checks what needs WordPress, PHP syntax and class-name collisions, so a push can still refuse a file `lps validate` passed.

```bash
lps validate
```

It also checks `environments` in `loopress.json`, and warns (without failing) about an `exclude` glob that matches no file.

## `lps dev`

Watch project files and push each change to the `local` environment as soon as you save it.

```bash
lps dev
lps dev --only=snippet,route
lps dev --skip=plugin
```

| Flag | Description |
|------|-------------|
| `--only <resources>` | Only watch these resources. Comma-separated or repeated |
| `--skip <resources>` | Skip these resources. Comma-separated or repeated |

Watched resources: `snippet`, `template`, `part`, `css`, `block`, `page`, `route`, `hook`, `plugin`.

`lps dev` always targets the environment named `local`, never any other: add one with `lps project config` first. To push to another environment, run the resource's `push` command with `--env`.

When none of the watched resource directories exist yet, `lps dev` stops with "Nothing to watch: none of the selected resource directories exist yet." Create one (for example `lps snippet pull`, or a `snippets/` directory) or widen `--only`, then start it again.

## Related

- [I Deleted 5,000 Lines of a Feature That Worked](/blog/removing-a-feature/)
