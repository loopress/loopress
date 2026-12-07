---
title: Leaving Loopress
description: What keeps working on a site once the Loopress plugin is deactivated or uninstalled, what stops, and how to move out with `lps eject`.
---

Your repository already holds everything as plain files: JSON for the configuration, PHP classes for the code, HTML for the pages. Nothing is locked on a Loopress server. The site is a different story: some resources are ordinary WordPress data once pushed and survive without the plugin, others are registered by the plugin on every request and stop the moment it is deactivated.

This page lists both, so you can plan the exit before you need it.

## Deactivating versus uninstalling

- **Deactivating** the plugin stops everything it registers at runtime (the "lost" rows below). Files and database rows stay, so activating it again brings everything back.
- **Uninstalling** it (deleting it from **Plugins**) also removes the whole `wp-content/loopress/` tree: REST route and hook files, `lib/`, dynamic blocks, built apps, and the Composer environment (`composer.json`, `composer.lock`, `vendor/`). Copy what you need out of that folder first, or rebuild it from your repository. While Loopress Full is active, its row on the **Plugins** screen counts what deleting it would remove (API routes, hooks, blocks, apps, the Composer vendor folder), for users who can delete plugins. The options Loopress stored its definitions in (`loopress_post_types`, `loopress_taxonomies`, `loopress_post_meta`, `loopress_roles`, `loopress_patterns`) and the page meta are left in the database.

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

Two cases still need your hands:

- **Apps**: `lps eject` leaves them out and says so. The `[loopress_app]` shortcode stops rendering once Loopress is deactivated. Before switching, replace each app with your own shortcode or block: copy the app's build output (its `assetsDir`, `dist/` by default) and enqueue its files from there.
- **Files it refuses**: when the project holds one of them, `lps eject` lists them all and writes nothing. Fix them, then run it again:
  - a REST route file declaring several classes, or two files for the same route: split it so each file has one class and one route
  - a hook file it cannot parse: one using a Loopress class other than the hook attributes, or an attribute argument that is not a plain string or integer
  - a block folder `lps block push` would refuse: fix what the push error says

If you would rather not use `lps eject` at all, the table above tells you what to re-create in a plugin of your own, each resource as its native WordPress call.

Keep the Loopress files in your repository until the site has run on the ejected plugin for a while: they are the reference for every value.
