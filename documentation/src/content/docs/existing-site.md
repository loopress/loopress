---
title: Take Over an Existing Site
description: Put a WordPress site built in wp-admin, or inherited, under Git. The two blockers to check first, what connecting does to the site, and what the first pull captures.
---

This guide is for a site that already exists and was built by clicking in wp-admin: a client site, an inherited site, one you built before using Git. Nothing on the site has to be restructured and the host stays the same. Two things can stop you, so check them first.

## Check the blockers

| Blocker | Why it matters | How to check |
|---|---|---|
| PHP older than 8.3 | The plugin needs PHP 8.3+, and PHP 8.4+ from its first release of January 2028. | **Tools → Site Health → Info → Server** in wp-admin, or ask your host. |
| `DISALLOW_FILE_MODS` set to `true` in `wp-config.php` | WordPress then refuses plugin and theme installs and uploads, and so does Composer. The automatic install of Loopress Full fails, and [Composer](/composer/) packages cannot be installed. The [templates, parts and CSS](/themes/#templates-and-parts) push still writes its child theme files. | Look for the constant in `wp-config.php`, or wp-admin has no **Add New Plugin** button. |
| Plain permalinks | The CLI talks to `/wp-json/`, which WordPress does not serve with the **Plain** structure. | **Settings → Permalinks** in wp-admin: choose any other structure and save. |

Without Full you still get [Loopress Light](/wordpress-plugin/#feature-comparison): ACF, forms, menus, custom post types, taxonomies, post meta, roles, options and theme styles. Install Light from the WordPress.org plugin directory, or [upload Full by hand](/wordpress-plugin/#installation) if the host allows uploads another way. If the constant is yours to change, remove it while you set up. If the host sets it, ask them, or work with Light.

## 1. Connect the site

Coming from [Getting Started](/getting-started/)? Skip to [step 2](#2-initialize-the-repository).

```bash
npm install -g @loopress/cli
lps project config
```

Enter the site's URL, then choose **Authorize in my browser**. WordPress asks you to log in and approve, and creates an [Application Password](/application-passwords/) for the CLI. Nothing goes through a Loopress server, and the credential stays on your machine. On a WordPress older than 7.0 the command falls back to manual entry.

If Loopress Full is not active on the site, the command offers to install it. If you say yes, it creates a temporary administrator account, installs and activates the plugin, then removes the account, even if the install fails. If you say no, the site keeps Loopress Light (or nothing, if no edition was there: install Light from WordPress.org). [Concepts](/concepts/#configuring-an-environment) details both steps.

Name the environment after what it is, and for an inherited live site select `production` as the **Environment type**: that type is what makes pushes ask for confirmation. Naming a `local` environment "production" does not turn the confirmation on.

## 2. Initialize the repository

```bash
mkdir client-site && cd client-site && git init
lps init
```

`lps init` writes [`loopress.json`](/loopress-json/), tying the repository to the site you just configured. Commit it before the first pull:

```bash
git add loopress.json .gitattributes && git commit -m "chore: connect the site"
```

`lps pull` counts an untracked file as work Git cannot bring back, so it refuses to run over `loopress.json` until it is committed.

## 3. Pull what the site already has

```bash
lps pull
git add . && git commit -m "chore: import the existing site"
lps app pull   # needs Loopress Full
lps theme pull
git add . && git commit -m "chore: import apps and themes"
```

[`lps pull`](/workflow/#lps-pull) writes every resource the site holds as files:

- With Light: ACF field groups, forms, menus, custom post types, taxonomies, post meta keys, roles, options, plugins and installed themes. Options are tracked by name, see [Options](/options/). Plugin and theme pulls read WordPress core endpoints, so they work on Light.
- With Full as well: hooks, API routes, snippets, block patterns, dynamic blocks and Composer packages.

Two things are pulled by their own command, so they follow the first commit: `lps theme pull` (installed theme versions, and a block theme's Site Editor customizations: Global Styles come with it) and, with Full, `lps app pull` for app bundles. Skip what the site does not have. Pushing plugins and themes needs Full, only their pull works on Light.

A resource the site does not use is skipped.

**Plugins are ticked, not all pinned.** In a terminal, `lps pull` (and `lps plugin pull`) shows the plugins installed on the site that the project does not track yet, as a list to tick. Leave unticked the ones that only belong to this environment. Without a terminal, or with `--json` or the MCP server, nothing is asked and no new plugin is pinned: run `lps plugin pull --plugin <slug>` for each plugin to track. Plugins already in `loopress.json` are always refreshed.

**Themes are not ticked.** `lps theme pull` pins every installed theme in `loopress.json`, the unused default themes (such as Twenty Twenty-Five) included. A theme with no version, such as the Loopress child theme, is skipped and not added. Remove the ones you do not want pushed from `loopress.json` before the first push.

**What it does not capture.** Posts, pages' content, orders, users and media are not read: they are content, and content is never put in Git. Pages you write as files and block templates are pushed to a site, never pulled, so a page built in the editor is not in your repository. The files of a child theme already on the site are not read either. The repository holds the site's configuration and code, not a copy of the site.

Pull is safe to run on a live site: it only reads from WordPress and only writes local files.

## 4. Work from the repository

From now on the loop is the one from [Getting Started](/getting-started/#3b-your-first-pull-and-push): edit a file, `lps diff`, `lps push`. When the client or an editor changes something in wp-admin, `lps diff` shows it and `lps pull` brings it back.

### Undoing a change made on the site

To put your version back, push it. A push stops before overwriting something changed on the site since your last pull or push, and names it, so you see what you are about to replace. The check compares against what this working copy last saw. A fresh clone or a CI runner has no such record: it reads the latest snapshot kept on the site, then the site's push log, and refuses to push when it cannot check. See [Rollback](/rollback/) and [Concepts](/concepts/). Review the list, then run `lps push --overwrite`. Most pushes can also be [rolled back](/rollback/).

The Loopress child theme is checked against what the last push wrote, from any machine: a file added, edited or deleted in its folder on the server stops the push, which names it. See [Templates and parts](/themes/#templates-and-parts).

A push is additive: it creates and updates, and it does not delete by default. Something the client created in wp-admin, a menu or an ACF field group for example, stays on the site after your push. To remove it, delete it in wp-admin, or pull it into your files first and remove it explicitly. See [push never deletes by default](/concepts/#push-never-deletes-by-default).

### The first push refuses the plugins you ticked

The plugins you ticked (or named with `--plugin`) were installed by hand, outside Loopress. The first `lps push` after the import refuses them with a message like: "plugin(s) are already installed outside Loopress ... Run `lps plugin push --force` instead of `lps push`, keeping only the flags that command accepts". `lps push` has no `--force`: taking a plugin over stays an explicit step, `lps plugin push --force`, with the same `--env` as the refused push (for example `lps plugin push --force --env production`). That command pushes plugins only: run `lps push` again afterwards so the other resources are applied. It lets Loopress take them over: it replaces each plugin's files with the WPackagist build, on the site you push to, which is production for an inherited site. Only run it once you have checked the versions, and keep premium plugins out of `loopress.json`. See [Plugins](/plugins/).

### Limits: page builders

A site built with a page builder such as Elementor is not fully taken over yet:

- Taking over an active Elementor plugin fails when Loopress syncs it through Composer.
- A page pushed over the existing one with `--overwrite` keeps rendering the builder's content: the builder's own data is stored apart from the page content Loopress writes.

Keep page-builder plugins out of `loopress.json` and leave their pages to wp-admin until both are fixed.

## WooCommerce

On a shop, Loopress reaches the `woocommerce_*` options (store address, currency, checkout and account settings), tracked by name. Leave the payment options out (see [Options](/options/#payment-options)): add them with the [filtered command](/options/#track-a-plugins-settings), which skips them, review the new files in `options/` and delete those of state options (such as `*_db_version`) and of the gateway settings the command leaves in (such as `woocommerce_bacs_settings` and `woocommerce_cod_settings`), commit the others, then `lps pull` (it refuses to run over uncommitted files). Tax rates, shipping zones and part of the payment gateway setup live in WooCommerce's own database tables, which no resource covers: configure them in wp-admin, they are not in the repository.

## Next steps

- [Concepts](/concepts/): environments, `--env`, dry runs
- [Multi-Environment Workflow](/workflow/): clone production to a staging site and compare
- [CI/CD Integration](/ci/): deploy from a pipeline
