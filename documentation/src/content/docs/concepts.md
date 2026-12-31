---
title: Concepts
description: Projects and environments, and how pull and push treat your files and the changes made on the site outside Loopress.
---

This page explains the rules every `lps` command follows. What Drupal calls configuration management, keeping a site's settings as files in Git, is what Loopress does for WordPress. The words used here and in the rest of the docs are in the [Glossary](/glossary/). The flags they share, dry runs, CI behavior and crash reporting are in [Common flags, dry runs and CI](/cli/common-flags/).

## Projects and environments

A **project** is one WordPress site you manage, and an **environment** is one installation of it: your local copy, a staging site, production. Each environment has a **type** (`local`, `staging` or `production`, WordPress's own vocabulary, see `wp_get_environment_type()`), a **name** you choose (what `--env` takes), its own URL and its own Application Password. The type, never the name, decides how careful Loopress is: an environment of type `production` asks for confirmation before a push, whatever it is called (`live`, `prod`...).

```bash
lps project config          # Add or update a project/environment
lps project list            # Show all configured projects and their environments
lps project switch          # Interactively pick the active project
lps project rm          # Remove a saved project or environment
lps project rotate          # Rotate the Application Password of the active (or --env) environment
```

### Configuring an environment

`lps project config` asks for the site first, then reads what it can from it:

| Prompt | Description |
|--------|-------------|
| WordPress URL | Full URL including scheme (`https://example.com`). Plain HTTP is allowed only to a local host (`localhost`, a private IP, a single-label name, or a `.test`, `.local`, `.internal`, `.lan`, `.home.arpa`, `.ddev.site` or `.lndo.site` name), and only for a site of type `local` |
| Project | An existing project, or a new one. Its name defaults to the site title and must not be used already. The project id commands use is derived from it (`my-site`) |
| How to authenticate | **Authorize in my browser (recommended)** or **Enter credentials manually** |
| Install Loopress | Only when neither edition is active: **Full** (default), **Light**, or no install |

The **environment type** (`local`, `staging` or `production`) is not asked: it is what the site reports (`wp_get_environment_type()`, `development` counts as `local`). It drives the production confirmation. It is asked only when it cannot be read: no plugin, a plugin too old, a site that does not answer, or a type Loopress does not know.

The **environment name**, what `--env` takes, is the type. The default target is the environment named `local`. Two cases differ:

- An environment of the project already has this URL: it is updated, keeping its name and its link to your Loopress account. Run the command again on the same URL to renew credentials. A change of type is printed. If the type is now `local` and no environment is named `local`, which `lps dev` needs, remove this one with `lps project rm`, then run `lps project config` again.
- The name is already taken by another URL: the command asks for another name, and never overwrites. A site that sets no type reports `production`, so a staging site may land here. To move an environment to another URL, run `lps project rm`, then `lps project config`.

By default the CLI runs a quick diagnostic against your site, then opens your browser to log in to WordPress and creates an [Application Password](/application-passwords/) named `Loopress CLI (<machine>)` for you automatically, no copy-pasting required. If the diagnostic fails or the browser flow can't complete, it falls back to manual entry: your WordPress username and an Application Password you generate yourself under **Users → Profile → Application Passwords**. You can also choose manual entry upfront.

Browser authorization needs WordPress 7.0 or later: older versions refuse to send the Application Password back to the CLI on your machine. The diagnostic reads your site's WordPress version and goes straight to manual entry on an older one. If the version is hidden (some security plugins remove it), the CLI tries the browser anyway; if WordPress then says the URL must be served over a secure connection, press Ctrl-C and run `lps project config` again with manual entry.

The browser flow talks to your site directly, without going through the cloud. The CLI opens a short-lived loopback server on `127.0.0.1`, which WordPress redirects to once you approve, and only accepts the credential if the redirect carries the one-time `state` value the CLI generated. A request sent with an `Origin` header (a script on another site) is rejected. WordPress puts the Application Password in that redirect URL, so the confirmation page immediately rewrites its own address to remove it from your browser history.

If neither edition is active on the site, `project config` then offers to install one. **Loopress Full** handles configuration and code. **Loopress Light** handles configuration only, comes from WordPress.org and is installed through the site's REST API, with no temporary account and no browser. If Light is installed but inactive, choosing it activates it. When Light is already active, nothing is asked.

For Full, it downloads the latest release, creates a temporary administrator account, uploads and activates the plugin through a headless local browser (Chrome, Edge or Chromium must be installed), then deletes the temporary account. The account is removed even if the install fails or you press Ctrl-C. If you press it while the account is being created, the command waits for the creation, removes the account and installs nothing. If the process is killed outright or the network drops before that, Loopress Full removes the leftover account within the hour once it's active, and shows a notice in wp-admin until then. If the install stopped before Full was activated, the next `lps project config` run on the same site removes it, and `lps doctor` reports it until then. This step is independent of the authentication mode. If the automatic install can't complete (some managed hosts block file uploads via `DISALLOW_FILE_MODS`), the command falls back to instructions for a [manual upload](/wordpress-plugin/#installation).

### The type is checked against the site

The type is only what the machine `config.json` says (written by `lps project config` from what the site reported), so the CLI checks it again before it relies on type `local` (`composer push` sending `require-dev`, `composer rollback`, `content copy`) and refuses on a mismatch. If the site cannot be reached, the check is skipped and the command carries on.

A site with no setting reports `production`. To declare a local site as local, add `define( 'WP_ENVIRONMENT_TYPE', 'local' );` to `wp-config.php` (LocalWP does it for you). With DDEV, run `ddev config --web-environment-add=WP_ENVIRONMENT_TYPE=local`. Then run `lps project config` again on the same URL to save the new type.

### Exporting an environment for CI

`lps project export --env <name>` prints to stdout a `config.json` holding only the current project (from `loopress.json`) and that one environment: no other project, no telemetry setting. It has the same format as the real file, so a CI job restores it unchanged. Each environment holds its WordPress Application Password in an `appPassword` field (not an account token). Configs and CI secrets made before the rename, with the field called `token`, are still read as is; the CLI only writes `appPassword`. Pipe it straight into your CI secret store:

```bash
cfg=$(lps project export --env production) && gh secret set LOOPRESS_CONFIG --body "$cfg"
cfg=$(lps project export --env production) && glab variable set LOOPRESS_CONFIG "$cfg" --type file --protected
```

The output is a credential: when stdout is a terminal, the command warns on stderr. An unknown environment, or no project, is an error that lists the available environments. The command is not exposed as an MCP tool. After `lps project rotate` (or an automatic rotation), the CI copy is revoked, export it again. See [CI/CD integration](/ci/#refreshing-the-secret).

### Where configuration lives

| File | Scope | Holds |
|------|-------|-------|
| `$XDG_CONFIG_HOME/loopress/config.json` (or `~/.config/loopress/config.json`) | Your machine | Projects, environments, URLs and Application Passwords, plus the active project |
| [`loopress.json`](/loopress-json/) | Your repository | Which project the repository belongs to, where each kind of file lives, pinned plugins and themes |

An environment saved before types existed has none: commands refuse it with "run `lps project config`" until you set one. After reading what the Loopress plugin reports, the CLI also warns when the site's `wp_get_environment_type()` disagrees with the configured type (`development` counts as `local`). A local site that never set `WP_ENVIRONMENT_TYPE` reports `production`, set it in `wp-config.php` to silence the warning. It is only a warning, nothing is blocked.

Credentials never go in the repository. To share projects between machines, see [Loopress Account](/account/).

### Targeting an environment

Commands run against the project set by `projectId` in `loopress.json`, or the active project (`lps project switch`) when there is none. Within that project, the environment is never remembered between commands:

1. `--env <name>` when passed.
2. Otherwise the `local` environment, if the project has one.
3. Otherwise the project's only environment.

A project with several environments and no `local` one needs `--env` on every command. So reaching a remote site is always spelled out in the command itself:

```bash
lps snippet push                 # local
lps snippet push --env staging   # staging
lps status --env staging         # preview what would be targeted
```

`--env` errors with the list of available environments if the name does not exist.

## How pull and push treat your files

### Pull mirrors the site

A `pull` writes one local file per object on WordPress, and **removes local files whose object no longer exists there**, so the directory mirrors the site. Only a file the site held at your last pull or push from this machine is removed: a file you created and never pushed is kept and listed as "not on the site yet", and on a fresh clone (nothing recorded yet) every file is kept. A file to remove that holds uncommitted changes in Git (or any such file outside a Git repository) is kept too, with one `Kept <file>: uncommitted local changes, run with --overwrite to remove it.` line, and the pull goes on (`--json` lists it under `kept`, next to `orphans`): `--overwrite` removes it like the others. A block or an app is a folder: it is removed as a whole, and kept when any file in it has uncommitted changes. In a terminal, the files about to be removed are listed and a confirmation is asked first (`--yes` skips it). In scripts and CI they are removed and reported, so existing pipelines keep working. Each feature page states which local files count as tracked, files outside that convention are never touched.

Single-file resources (`menus/menu-locations.json`, Global Styles) are always overwritten in place.

### Every file carries its identity

Each resource identifies an object by a stable value stored in the file: a snippet's or form's `id`, an ACF object's `key`, a menu's or a post's `slug`, an option's `name`. `push` uses it to update the right object even if you rename the file. That's why you should **pull before editing locally**: a file written by `pull` always carries its identity.

When a file's id doesn't exist on the target site (a fresh install, another environment), `push` creates the object instead and renames the local file to match the id WordPress assigned.

### Push never deletes by default

A `push` creates and updates, it doesn't remove what you don't have locally. The exceptions are explicit: [`lps route push`](/routes/#lps-route-push) and [`lps hook push`](/hooks/#lps-hook-push) mirror the repo, they delete what the site has and the repo does not (server files) (they are listed first, `--no-prune` keeps them, and `--dry-run` shows them), `--prune` on [`lps plugin push`](/plugins/#lps-plugin-push) deactivates untracked plugins, `--prune` on [`lps snippet push`](/snippets/#lps-snippet-push) deletes the site snippets with no local file, removing an entry from the [plugin lockfile](/plugins/#file-format) or the [theme lockfile](/themes/) uninstalls it (never the active theme), [`lps theme child push`](/themes/#templates-and-parts) mirrors the project into the Loopress child theme (a template, part or CSS file deleted locally is removed from it), and the `remove` commands delete one object on purpose.

Every real push also saves a snapshot of what it replaced, so you can undo it with [`rollback`](/rollback/). An app push above the snapshot size limit keeps no copy of the builds it replaced, so `lps app rollback` refuses to put them back. An app build pushed from another machine can be restored when the site still serves its files: see [`lps app rollback`](/apps/#lps-app-rollback). See [which resources support it](/rollback/#which-resources-support-it).

A push names what it leaves in place: `Left 1 post type in place, not present locally: film. Remove it with \`lps cpt rm film\`.` This covers post types, taxonomies, post meta, roles, patterns, pages, dynamic blocks and snippets, and forms, nav menus and ACF objects, which are deleted in wp-admin. Items under an [excluded](#holding-a-feature-back-from-an-environment) path are not named. A dry run prints the same line.


### Holding a feature back from an environment

A branch often carries a feature that isn't ready for production next to changes that are. List the feature's files under `environments.<name>.exclude` in `loopress.json`, as globs relative to `rootDir`, and that environment never receives them:

```json
{
  "environments": {
    "production": {
      "exclude": [
        "cpt/vocabulary-games.json",
        "meta/vocabulary-games.json",
        "hooks/vocabulary-games-page.php",
        "theme/templates/*-vocabulary-games.html"
      ]
    }
  }
}
```

`*` matches within one directory, `**` across directories, `?` one character, `{a,b}` either one. `[id]` is literal. A glob that names a directory (`apps/games`) covers everything inside it.

Excluded means "leave alone", not "absent": an excluded file is never pushed, and never pruned or mirrored away either. `route push` and `hook push` keep a server file under an excluded path, and the child theme keeps the site's copy of an excluded template or part. Adding an exclude never deletes the feature from the environment.

- `lps push` (and each `lps <resource> push`) and `lps diff` honor it. `lps diff` lists excluded items in their own "held back" group, not as drift, and its exit code ignores them. A push names what it held back, `--dry-run` included.
- `lps pull` and `lps dev` ignore it: the feature keeps flowing into your files and to `local`.
- `lps validate` warns about a glob that matches no file, a typo would let the feature through.
- Exclusion works on whole files: one menu item or one option inside a file can't be held back. Put it in its own file, or edit it by hand. A dynamic block is excluded as its whole folder (`blocks/<slug>`), not file by file. The theme CSS (`theme/css/`, `theme/blocks/`) is bundled whole and can't be excluded.

### Changes made outside Loopress

**Drift** is any difference between your repository and a site, whatever its cause: work you have not pushed yet is drift, and normal before a push. A change made on the site outside Loopress is the drift to look at.

See also [Safety](/safety/), which lists what stops or asks before a change goes through.

Before writing, a push compares the site with the state this machine last saw, left by its last `pull` or `push` (and, for options, by `lps option add`). If an object was changed or deleted there since (in wp-admin, with another tool) and the push would write a different version over it, or bring it back, the push stops and names those objects:

```text
Changed on https://acme.com outside Loopress since this machine last pulled or pushed (2026-10-12T09:14:02.000Z), this push would overwrite: header-menu, footer-menu (deleted on the site).
```

Review the difference with `lps diff --only <resource>`, then either bring the site's version into your files (`pull`, or copy the change by hand), or push with `--overwrite` to replace it. For an object deleted on the site, `pull` deletes its file too, and `--overwrite` puts the object back, except a [managed page in the trash](/pages/#what-gets-refused): restore it in wp-admin first. In a terminal the push asks instead of stopping, and a `--dry-run` only warns.

If the site's current state cannot be read (it is unreachable, or refuses the request), the check cannot run, so the push stops before writing anything and names the cause. `--overwrite` skips the check: the push goes on, with a warning that no rollback snapshot was saved. The child theme is the exception: its push replaces a whole folder, so it never goes on without reading it.

Objects added on the site and absent from your files are never flagged, a push doesn't touch them. Nor is what Loopress deleted itself from this machine (`lps <resource> rm`, a push that prunes, a rollback). The [child theme](/themes/#templates-and-parts) is different: a push replaces its whole folder, so a file added there on the server stops it too. A site rebuilt from scratch under the same environment name reads as if everything was deleted on it: push once with `--overwrite`. Once a `pull` brings the change into your files, the push goes through.

This relies on a record kept in `.loopress/last-seen/` (git-ignored) by every pull and push, next to the [snapshots](/rollback/#where-snapshots-live), so it protects a push from the same machine. A new clone or a CI runner has no such record: it compares with the latest [snapshot kept on the site](/rollback/#where-snapshots-live) by the last push, and, for a resource the site holds no snapshot of yet, with the site's push log (resource level). The message then says `since the last push` instead of `since this machine last pulled or pushed`. Templates and template parts don't need it: a Site Editor edit stays in the database and keeps winning over the pushed file, and the push warns about it.

### Links to another environment

Content copied from one site often keeps that site's absolute URLs. When an option value, a page, a template, a template part or a block pattern holds an absolute URL whose host is another environment of the project, the push warns, `--dry-run` included, and names the URLs:

```text
pages/about links to the "staging" environment (staging.acme.com), it will still point there on production: https://staging.acme.com/contact. Use a relative path (/about) instead.
```

The push never rewrites them, and still goes through. Relative paths (`/contact`), links to the target environment itself and links to any other site pass without a warning. Environments are told apart by host and port, so `localhost:8080` and `localhost:8081` count as two. Menus run their own check on custom item URLs, see [Menus](/menus/).

## Coming from WP-CFM, WP Migrate or your host

The same words mean different things in other tools. For every other WordPress tool, "push" moves a database. In Loopress, `push` writes configuration and code, never posts, orders or users.

| You know | In Loopress |
|----------|-------------|
| WP-CFM push (database to files) | `lps <resource> pull` |
| WP-CFM pull (files to database) | `lps <resource> push` |
| WP Migrate pull (production database down to local) | `lps content copy`, which replaces local posts, pages, public custom post types and terms, also applies the source's plugins, theme and tracked configuration locally, and never copies users, comments or orders. See [`lps content copy`](/workflow/#lps-content-copy) |
| Your host's "push to live" | The same commit, pushed to production: `lps push --env production`. It sends your working tree files, so check out the intended commit and keep the tree clean first |

## Troubleshooting

When a command fails and the cause is unclear, run [`lps doctor`](/cli/doctor/): it checks that the site is reachable, the plugin installed, and the credentials valid, each with a corrective action. If authentication fails with a `401`, see [Application Passwords](/application-passwords/).

## Related

- [Why I Built Loopress](/blog/why-i-built-loopress/)
- [WordPress Has a DX Problem, and Developers Are Paying for It](/blog/wordpress-has-a-dx-problem/)
