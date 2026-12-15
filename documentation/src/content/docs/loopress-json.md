---
title: loopress.json Reference
description: Every field of the project-level loopress.json file, its default, and which commands read it.
---

`loopress.json` sits at the root of your repository and ties it to a Loopress project. It says where each kind of tracked file lives and which WordPress.org plugins and themes the project pins. Commit it to Git.

[`lps init`](/cli/init/) generates it interactively. You can also write it by hand:

```json
{
  "projectId": "my-site",
  "rootDir": ".",
<<<<<<< Updated upstream
  "snippetDir": "snippets",
=======
  "snippetsDir": "snippets",
>>>>>>> Stashed changes
  "routeDir": "routes",
  "plugins": {
    "code-snippets": "latest",
    "woocommerce": "9.4.2"
  },
  "themes": {
    "generatepress": "3.4.0"
  }
}
```

Every field is optional. A field left out takes its default.

## Project

| Field | Default | Description |
|-------|---------|-------------|
| `projectId` | none | Name of a project configured with [`lps project config`](/concepts/#projects-and-environments). Takes precedence over the globally active project for every command run in this directory. |
| `rootDir` | `.` | Base directory. Every other path in this file is resolved relative to it. |

## Resource directories

Each directory is relative to `rootDir`. The `path` argument of a command (`lps snippet push ./wp-snippets`) overrides it for one run.

| Field | Default | Holds | Used by |
|-------|---------|-------|---------|
| `snippetDir` | `snippets` | Code snippets and their `.json` sidecars | [`lps snippet`](/snippets/) |
| `snippetsDir` | | Deprecated, renamed `snippetDir`. Still read when `snippetDir` is absent, with a warning. Removed at 1.0 | [`lps snippet`](/snippets/) |
| `acfDir` | `acf` | ACF field groups, post types, taxonomies and options pages | [`lps acf`](/acf/) |
| `formDir` | `forms` | WPForms forms | [`lps form`](/forms/) |
| `menuDir` | `menus` | Nav menus, one file per menu, plus `menu-locations.json` | [`lps menu`](/menus/) |
| `cptDir` | `cpt` | Custom post types, one `<slug>.json` file of `register_post_type()` arguments each | [`lps cpt`](/custom-post-types/) |
| `taxonomyDir` | `taxonomies` | Taxonomies, one `<slug>.json` file of `register_taxonomy()` arguments plus `object_type` each | [`lps taxonomy`](/taxonomies/) |
| `metaDir` | `meta` | Post meta keys, one `<post-type>.json` file mapping each key to its `register_post_meta()` arguments | [`lps meta`](/post-meta/) |
| `roleDir` | `roles` | User roles, one `<slug>.json` file with a name and capabilities | [`lps role`](/roles/) |
| `optionDir` | `options` | Tracked `wp_options` rows, only the ones added with `lps option add` | [`lps option`](/options/) |
<<<<<<< Updated upstream
| `themeStyleDir` | `theme` | The active block theme's Global Styles | [`lps theme style`](/themes/#global-styles) |
| `routeDir` | `routes` | REST route files | [`lps route`](/routes/#commands) |
| `apiDir` | | Deprecated, renamed `routeDir`. Still read when `routeDir` is absent, with a warning. Removed at 1.0 | [`lps route`](/routes/#commands) |
=======
| `themeStyleDir` | `theme` | The active block theme's Global Styles | [`lps theme style`](/theme-styles/) |
| `routeDir` | `routes` | REST route files | [`lps route`](/routes/cli/) |
| `apiDir` | | Deprecated, renamed `routeDir`. Still read when `routeDir` is absent, with a warning. Removed at 1.0 | [`lps route`](/routes/cli/) |
>>>>>>> Stashed changes
| `hookDir` | `hooks` | Hook files (actions, filters, cron) | [`lps hook`](/hooks/) |
| `blockDir` | `blocks` | Dynamic blocks, one `<slug>/` folder holding `block.json` and `render.php`, registered as `loopress/<slug>` | [`lps block`](/dynamic-blocks/) |
| `pageDir` | `pages` | Static HTML pages | [`lps page`](/pages/) |
| `patternDir` | `patterns` | Block patterns, one `<slug>.html` file of block markup, registered as `loopress/<slug>` | [`lps pattern`](/block-patterns/) |
| `templateDir` | `theme/templates` | Block templates, written to the Loopress child theme | [`lps theme child`](/themes/#templates-and-parts) |
| `partDir` | `theme/parts` | Block template parts, written to the Loopress child theme | [`lps theme child`](/themes/#templates-and-parts) |
| `cssDir` | `theme/css` | Global theme CSS, `style.css` is the entry, bundled into the child's `style.css` | [`lps theme child`](/themes/#theme-css) |
| `blockCssDir` | `theme/blocks` | Per-block CSS (`<namespace>/<block>.css`), loaded only where the block renders | [`lps theme child`](/themes/#theme-css) |
| `appDir` | `apps` | Single-page app bundles, one subdirectory per app | [`lps app`](/apps/#commands) |

## API

| Field | Default | Description |
|-------|---------|-------------|
<<<<<<< Updated upstream
| `api.namespace` | `loopress-api/v1` | REST namespace the [REST routes](/routes/routes/#the-route-namespace) register under. Lowercase letters, digits and hyphens, then a version segment (`acme/v1`); `loopress/v1`, WordPress core's namespaces (`wp/*`, `oembed/*`, `wp-site-health/*`) and one another plugin registered are refused. Changing it moves every route URL. [`lps route push`](/routes/#commands) sends it before the routes, `lps route pull` writes it, `lps route diff` and `lps diff` report a difference, `lps validate` checks it. |
=======
| `api.namespace` | `loopress-api/v1` | REST namespace the [REST routes](/routes/routes/#the-route-namespace) register under. Lowercase letters, digits and hyphens, then a version segment (`acme/v1`); `loopress/v1` is reserved. Changing it moves every route URL. [`lps route push`](/routes/cli/) sends it before the routes, `lps route pull` writes it, `lps route diff` and `lps diff` report a difference, `lps validate` checks it. |
>>>>>>> Stashed changes

## Plugins and themes

| Field | Description |
|-------|-------------|
| `plugins` | WordPress.org plugins the project pins, keyed by slug. A value is an exact version (`"9.4.2"`), `"latest"`, or `{"version": "1.7.2", "active": false}` for a plugin kept installed but inactive. Written by `lps plugin pull` and `lps plugin add`. See [Plugins](/plugins/#file-format). |
| `themes` | WordPress.org themes the project pins, keyed by slug, with an exact version or `"latest"`. Written by `lps theme version pull` and `lps theme add`. Never switches the active theme. See [Themes](/themes/). |
| `activateChildTheme` | `true` to keep the Loopress child theme active: `lps theme child push`, and so `lps push`, activates it when it isn't. `false` by default. See [templates and parts](/themes/#templates-and-parts). |

`loopress.json` is what WordPress sees: plugins, themes, their active state. A `composer.json` in the repository holds the PHP libraries your code needs, never plugins or themes, see [where the Composer files live](/plugins/#where-the-composer-files-live).

## Environments

| Field | Description |
|-------|-------------|
| `environments.<name>.exclude` | Globs relative to `rootDir` of files the environment named `<name>` never receives: never pushed, pruned or mirrored away there, held back in `lps diff`. See [holding a feature back](/concepts/#holding-a-feature-back-from-an-environment). |

## Runtime

| Field | Description |
|-------|-------------|
| `runtime.wordpress` | The WordPress minor version production runs, such as `6.6`. |
| `runtime.php` | The PHP minor version production runs, such as `8.1`. |

You don't write it. [`lps pull`](/workflow/#lps-pull) of an environment of type `production` records it (the minor only, so a security release doesn't change it), and leaves it alone for any other type. A plugin too old to report its versions leaves it untouched. Commit it like the plugin versions, so CI can test on the same stack.

## Editor validation

The JSON Schema for this file ships with the CLI package, as `@loopress/cli/schema/project-config`. Point your editor's JSON schema setting at it to get completion and validation for every field above.

## Not in this file

- **Credentials and environment URLs** live in the global config on your machine (`~/.config/loopress/config.json`), never in the repository. See [Projects and environments](/concepts/#projects-and-environments).
- **App settings** live in each app's own `loopress.app.json`. See [Single-Page Apps](/apps/#loopressappjson).
