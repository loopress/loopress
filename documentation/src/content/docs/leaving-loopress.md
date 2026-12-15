---
title: Leaving Loopress
description: What keeps working on a site once the Loopress plugin is deactivated or uninstalled, what stops, and how to move out with `lps eject`.
---

Your repository already holds everything as plain files: JSON for the configuration, PHP classes for the code, HTML for the pages. Nothing is locked on a Loopress server. The site is a different story: some resources are ordinary WordPress data once pushed and survive without the plugin, others are registered by the plugin on every request and stop the moment it is deactivated.

This page lists both, so you can plan the exit before you need it.

## Deactivating versus uninstalling

- **Deactivating** the plugin stops everything it registers at runtime (the "lost" rows below). Files and database rows stay, so activating it again brings everything back.
<<<<<<< Updated upstream
- **Uninstalling** it (deleting it from **Plugins**) also removes the whole `wp-content/loopress/` tree: REST route and hook files, `lib/`, dynamic blocks, built apps, and the Composer environment (`composer.json`, `composer.lock`, `vendor/`). Copy what you need out of that folder first, or rebuild it from your repository. While Loopress Full is active, its row on the **Plugins** screen counts what deleting it would remove (API routes, hooks, blocks, apps, the Composer vendor folder), for users who can delete plugins. The options Loopress stored its definitions in (`loopress_post_types`, `loopress_taxonomies`, `loopress_post_meta`, `loopress_roles`, `loopress_patterns`) and the page meta are left in the database.
=======
- **Uninstalling** it (deleting it from **Plugins**) also removes the whole `wp-content/loopress/` tree: REST route and hook files, `lib/`, dynamic blocks, built apps, and the Composer environment (`composer.json`, `composer.lock`, `vendor/`). Copy what you need out of that folder first, or rebuild it from your repository. The options Loopress stored its definitions in (`loopress_post_types`, `loopress_taxonomies`, `loopress_post_meta`, `loopress_roles`, `loopress_patterns`) and the page meta are left in the database.
>>>>>>> Stashed changes

## What survives

| Resource | Without the plugin | Why |
|---|---|---|
| [Options](/options/), [menus](/menus/), [theme styles](/themes/#global-styles), content | Survives | Native WordPress data |
| [ACF](/acf/), [forms](/forms/), [snippets](/snippets/) | Survives | Stored by ACF, WPForms, Code Snippets or WPCode, which keep running |
| [Plugins](/plugins/), [themes](/themes/) | Survives, the Composer manifest is lost on uninstall | Files in `wp-content/plugins/` and `wp-content/themes/`. `composer.json` and `composer.lock` live in `wp-content/loopress/` |
| [Templates and parts](/themes/#templates-and-parts) | Survives | Files of the `<parent>-loopress` child theme |
| [Theme CSS](/themes/#theme-css) | **Lost** | Written into the child theme's `style.css` and `blocks/` folder, but enqueued by the plugin |
| [Custom post types](/custom-post-types/), [taxonomies](/taxonomies/) | **Lost**, their posts and terms become unreachable | `register_post_type()` and `register_taxonomy()` run on every request from a stored option |
| [Post meta](/post-meta/) | **Lost** registration, the values stay | `register_post_meta()` runs on every request: type, default and REST exposure are gone |
| [Roles](/roles/) | **Lost**, users keep a role that no longer exists and lose its capabilities | Kept out of the roles option on purpose, added on every request |
| [Hooks](/hooks/) | **Lost** | `#[Action]`, `#[Filter]` and `#[Cron]` are bound by the plugin |
| [REST routes](/routes/), `lib/` | **Lost** | Dispatched by the plugin under `loopress-api/v1` (or the configured `api.namespace`), `LoopressLib\` autoloaded by it |
| [Composer libraries](/composer/) | **Lost** autoload, deleted on uninstall | `wp-content/loopress/vendor/`, loaded by the plugin |
| [Dynamic blocks](/dynamic-blocks/), [block patterns](/block-patterns/) | **Lost** | Registered by the plugin from `wp-content/loopress/blocks/` and a stored option |
| [Apps](/apps/) | **Lost** | The `[loopress_app]` shortcode and its assets come from the plugin, the files are deleted on uninstall |
| [Static pages](/pages/) | **Empty** between the theme's header and footer | The HTML is in the `_loopress_page_html` post meta, `post_content` is empty, and a `the_content` filter of the plugin inserts it |

ACF, WPForms, Code Snippets and WPCode resources survive only as long as those plugins stay installed: Loopress pushed into them, it does not replace them.

## Moving out with `lps eject`

[`lps eject`](/cli/eject/) turns the repository into one ordinary WordPress plugin, in `eject/<project-slug>/`. It reads the files only and never contacts a site. The plugin registers every "lost" resource of the table above, except apps, as the plain WordPress call it stands for: post types, taxonomies, post meta, roles, patterns, hooks (`#[Action]`, `#[Filter]`, `#[Cron]` become `add_action()`, `add_filter()` and `wp_schedule_event()`), REST routes under the same namespace, `lib/`, Composer libraries, dynamic blocks, static pages and the theme CSS enqueue. Apps are the exception: eject does not generate them, so app rendering is not preserved. It stays idle while Loopress is active, so nothing runs twice in between.

1. Run `lps eject` (add `--dry-run` to list what it would generate first).
2. Install the generated folder on the site like any plugin, and activate it.
3. Deactivate Loopress, then check the site: the plugin takes over on the next request.
4. Uninstall Loopress.

The generated files, what each resource becomes and the Composer step are detailed in [`lps eject`](/cli/eject/).

## What eject leaves out or refuses

<<<<<<< Updated upstream
Two cases still need your hands:
=======
- **Custom post types and taxonomies**: one `register_post_type()` or `register_taxonomy()` call on `init` per file of `post-types/` and `taxonomies/`, with the same slug and arguments. Keep the slugs, or the existing posts and terms are orphaned. Visit **Settings → Permalinks** once afterwards to flush the rewrite rules.
- **Post meta**: one `register_post_meta()` call per key, with the arguments from `post-meta/`.
- **Roles**: one `add_role()` per file of `roles/`, with the same slug and capabilities, or `wp role create` with WP-CLI. Unlike Loopress, this writes the role to the database, which is what you want once it is gone. Do it after deactivating Loopress: while it is active, it strips its own role slugs from every save of the roles option, and `add_role()` does nothing for a slug that already exists.
- **Hooks**: copy the hook classes and replace each `#[Action]` or `#[Filter]` attribute with the matching `add_action()` or `add_filter()` call, with the same hook name, priority and accepted arguments. A `#[Cron]` method needs both: `add_action()` to bind the method to its event hook, and `wp_schedule_event()` to schedule that hook, guarded by `wp_next_scheduled()` so it is scheduled only once. Drop the `use Loopress\...` lines.
- **REST routes and `lib/`**: copy the route classes and `lib/`, and register each route with `register_rest_route()` on `rest_api_init`, under the same namespace as before (`loopress-api/v1`, or the one set with [`api.namespace`](/loopress-json/#api)), so client URLs do not change. Give each one a `permission_callback` at least as strict as before (the default is `manage_options`), never `__return_true` for a route that was protected. Replace the `LoopressLib\` autoload with your own `require` lines or a PSR-4 autoloader.
- **Composer libraries**: copy the project's `composer.json` (libraries only, plugins and themes are already installed) into your plugin, run `composer install` there, and `require` its `vendor/autoload.php`. A [snippet using a package](/composer/using-in-snippets/) needs that autoload loaded first.
- **Dynamic blocks**: copy each block folder from `blocks/` and call `register_block_type()` on it.
- **Block patterns**: one `register_block_pattern()` per pattern, with the content of its file.
- **Apps**: copy each app's build output (its `assetsDir`, `dist/` by default) and enqueue its files from your own shortcode or block.
- **Theme CSS**: enqueue the child theme's `style.css` on `wp_enqueue_scripts` with `wp_enqueue_style()`, and each `blocks/<namespace>/<block>.css` with `wp_enqueue_block_style()`.
- **Static pages**: either paste each page's HTML from `pages/` into the page's content in the editor, or ship the `pages/*.html` files in your plugin with a `the_content` filter that returns the file matching the page slug. The first makes the pages editable in wp-admin again, the second keeps them locked to code.
>>>>>>> Stashed changes

- **Apps**: `lps eject` leaves them out and says so. The `[loopress_app]` shortcode stops rendering once Loopress is deactivated. Before switching, replace each app with your own shortcode or block: copy the app's build output (its `assetsDir`, `dist/` by default) and enqueue its files from there.
- **Files it refuses**: when the project holds one of them, `lps eject` lists them all and writes nothing. Fix them, then run it again:
  - a REST route file declaring several classes, or two files for the same route: split it so each file has one class and one route
  - a hook file it cannot parse: one using a Loopress class other than the hook attributes, or an attribute argument that is not a plain string or integer
  - a block folder `lps block push` would refuse: fix what the push error says

If you would rather not use `lps eject` at all, the table above tells you what to re-create in a plugin of your own, each resource as its native WordPress call.

Keep the Loopress files in your repository until the site has run on the ejected plugin for a while: they are the reference for every value.
