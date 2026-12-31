---
title: Plugins
description: WordPress.org plugin versions in Git, as pins in loopress.json, installed by lps plugin push. Plugin settings are not part of the pins.
edition: full
---

**`loopress.json` is what WordPress sees (plugins, themes, their active state). `composer.json` is what your PHP code needs (libraries).** Each file has one job: adding a PHP library to `composer.json` never changes how your plugins are declared.

The `plugin` command group tracks WordPress.org plugins as pins in `loopress.json`. Loopress installs them on the site by running **Composer with the [WPackagist](https://wpackagist.org/) repository** inside WordPress, with no SSH and no need for a `composer.json` in your repo. Entries pinned to an exact version install identically on every environment. `latest` entries are re-resolved by Composer on each push, so environments pushed at different times can land on different versions.

## Quick example

```bash
# 1. Track a plugin in loopress.json
lps plugin add wordpress-seo --version 24.0

# 2. Commit, then install the identical set on another environment
git add loopress.json && git commit -m "feat: pin wordpress-seo"
lps plugin push --env staging
```

## File format

```json
// loopress.json
{
  "plugins": {
    "woocommerce": "9.4.2",
    "wordpress-seo": "latest",
    "hello-dolly": {"version": "1.7.2", "active": false}
  }
}
```

Keys are [WordPress.org](https://wordpress.org/plugins/) plugin slugs. Each value is either:

- an **exact version** to pin (`"9.4.2"`), installed on every push and reported as drift if the site diverges, or
- `"latest"`, which updates that plugin to the newest release on every push. Because it re-resolves each time, it is not reproducible across environments.

Either form keeps the plugin **active**. To keep a plugin installed but inactive, use the object form `{"version": "1.7.2", "active": false}`: `lps plugin pull` writes it for every plugin that is inactive on the site, and `lps plugin push` deactivates the plugin if it is active. The object takes only `version` and `active`: `lps validate` and `lps plugin push` reject any other key (a typo such as `activate` would otherwise be ignored).

**Removing an entry uninstalls the plugin** on the next push (shown in the plan, with a confirmation prompt). Without a terminal, in CI for example, the push refuses to uninstall and fails until you pass `--yes`. The [MCP server](/cli/mcp/) shows the uninstall in its preview and passes `--yes` when the agent confirms.

Removing the last entry is the exception: the plugin stays installed. `lps plugin push` and `plugin_push` then refuse and ask you to run `lps plugin pull` or `lps plugin add <slug>`, and `lps push` skips the plugin step.

An uninstall deactivates the plugin, then removes its files: WordPress's uninstall routine does not run. With Contact Form 7 6.2.7 and Redirection 5.10.1, the options, posts and database tables stayed on the site, and `lps plugin rollback` reinstalled and reactivated both plugins with that data. A plugin that deletes data when it is deactivated would still lose it.

### Where the Composer files live

The `composer.json` and `composer.lock` Composer generates for your plugins stay **on the site** (`wp-content/loopress/`), not in your repo. Exact-version pins in `loopress.json` reproduce identically on every environment; `latest` pins are resolved per push and do not.

A `composer.json` in your repo (from `lps composer init`) is for PHP libraries only, see the [`composer` command group](/composer/cli/). A `wpackagist-plugin/*` or `wpackagist-theme/*` entry in it is an error: `lps validate`, `lps plugin push`, `lps theme version push`, `lps composer push` and `lps push` refuse it and print the block to paste in `loopress.json`.

## Behavior

- **The pins don't show in wp-admin.** The Loopress admin page has no view of them: installed plugins are on WordPress's own **Plugins** screen.
- **Exact pins reproduce identically**; a `"latest"` entry is re-resolved on each push.
- **Every real push saves a snapshot**, so `lps plugin rollback` puts it back, see [Rollback and Snapshots](/rollback/).
- **A Composer run can outlive the request.** When `lps plugin push` or a plugin or theme rollback times out, the CLI ends its message with "The Composer run may still be in progress on the server. Once it is done, check `lps plugin status`", and adds "and activate \<slug> if needed" when the run had switched plugins off. Wait a minute, run `lps plugin status`, then activate what is still off. `lps composer push` prints the same first sentence with no next step: wait, then run `lps diff --only composer` and push again if it still reports a difference.
- **An uninstall checks that the files are gone.** After `lps plugin push` or a plugin or theme rollback, the plugin checks that every package Composer dropped from `composer.lock` left no folder behind. If one is still there, the command fails with `Composer removed these packages from composer.lock but their folders are still on the server:` and the path of each folder, instead of reporting success. Delete the folder (from wp-admin for a plugin or a theme), then run `lps plugin status`.
- **A snapshot without `composer.json` cannot be rolled back.** `lps plugin rollback` and `lps theme version rollback` fail with `The snapshot has no composer.json.` for a snapshot that predates the Composer files. Pick another one with `--list` and `--to <id>`.
- **`lps plugin audit` fails when wpvulnerability.net is down, on purpose.** The message is `Could not reach the vulnerability database (wpvulnerability.net) for "<slug>": ... Audit aborted so a service outage is not reported as a clean result.` A malformed answer aborts the same way. A CI job running the audit therefore goes red during an outage instead of passing unchecked: retry the job, do not skip the step.

### Limits

- **WordPress.org plugins only.** Premium plugins (ACF Pro, Gravity Forms, …) aren't on WPackagist, so Loopress can't install or version them. It does still see them on the site: `plugin pull` offers them like any other plugin (leave them unticked), `plugin status` marks them untracked, `--prune` skips them (it only deactivates plugins WordPress.org knows, and lists the others as `skipped <slug>`), and `--force` replaces the files of a colliding folder. Keep premium plugins out of `loopress.json`.
- **No rollback of database migrations.** A downgrade replaces files only, `lps plugin rollback` included.
- **Multisite** plugin pinning is not supported yet.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--dry-run`, `--json` and `--yes`, each where it applies.

| Command | What it does |
|---------|--------------|
| `lps plugin pull` | Snapshot the project's plugins into `loopress.json`, each **pinned to the version running on the site**, with its active state: an inactive plugin is written as `{"version": "…", "active": false}` so the next push leaves it inactive. |
| `lps plugin push` | Install the pins on the site via Composer + WPackagist, and apply each plugin's active state. |
| `lps plugin rollback` | Every real `lps plugin push` saves a [snapshot](/rollback/) of the installed plugins (version, active state, managed by Loopress or not) before and after it runs. `lps plugin rollback` puts the most recent one back: it sets Composer back to the earlier versions, so a plugin the push installed is uninstalled and one it uninstalled is reinstalled, then it activates or deactivates each plugin as it was. `--list` shows the snapshots, `--to <id>` picks an older one. |
| `lps plugin add woocommerce` | See below. |
| `lps plugin status` | Compare the site against `loopress.json` and exit non-zero on drift (usable in CI). With `--json`, the result lists what differs (`missing`, `wrongVersion`, `inactive`, `unexpectedlyActive`, `collisions` for a plugin installed outside Loopress, `removed` for one dropped from `loopress.json`), still with exit code 1. |
| `lps plugin audit` | Check every pinned plugin against a WordPress vulnerability database ([wpvulnerability.net](https://www.wpvulnerability.net/)) and the WordPress.org plugin API for health signals (removed from the directory, PHP requirement, abandonment). Exits non-zero when a known vulnerability affects a pinned version. |
| `lps plugin outdated` | Compare every plugin in `loopress.json` to the latest version on WordPress.org. The table lists the slug, the current pin, the latest version and the jump (`major`, `minor` or `patch`). Plugins that are not on WordPress.org (zip, premium) are listed as `unknown`, never as an error, a plugin closed on WordPress.org is reported as `closed` and fails the check, and a `latest` pin is never behind. Exits non-zero when a plugin is behind, so it works in CI. Add `--json` for a machine-readable result. It reads `loopress.json` only: no configured project or environment is needed, and the same goes for `lps plugin update` and `lps plugin audit`. |
| `lps plugin update [slug...]` | Rewrite plugin versions in `loopress.json` to the latest WordPress.org release, for every plugin or only the slugs you name. |

### `lps plugin pull`

Snapshot the project's plugins into `loopress.json`, each **pinned to the version running on the site**, with its active state: an inactive plugin is written as `{"version": "…", "active": false}` so the next push leaves it inactive.

Plugins the project already tracks are always refreshed. Every other plugin installed on the site is offered as a list to tick, **unticked by default**: a pull from production should not bring its cache, security or backup plugins (LiteSpeed Cache, Wordfence, UpdraftPlus) into the project. Leave them unticked: `lps plugin push` leaves a plugin the project doesn't track installed and active (only `--prune` deactivates it), so production keeps them and other environments never get them.

| Flag | Description |
|------|-------------|
| `--plugin <slug>` | Start tracking this installed plugin too, without asking. Repeatable |
| `--yes` / `-y` | Don't ask: refresh the tracked plugins and those named with `--plugin` only |

Without a terminal (CI, `--json`, the MCP server) nothing is asked either: only the tracked plugins and the ones named with `--plugin` are written. The others are listed as not tracked.

```console
Pulling plugins from https://example.com
  - Not tracked: wordfence, litespeed-cache (add one with `lps plugin pull --plugin <slug>`)
Wrote 4 plugins to loopress.json
  + Added: contact-form-7
  ~ Updated: woocommerce 9.4.2 → 9.5.0
```

The plugins always go to `loopress.json`, even when the repo has a `composer.json`: that file holds libraries, and the site describes its plugins here.

### `lps plugin push`

Install the pins on the site via Composer + WPackagist, and apply each plugin's active state.

| Flag | Description |
|------|-------------|
| `--force` | Allow downgrades, and let Loopress take over a plugin installed by hand (replaces its files) |
| `--prune` | Deactivate WordPress.org plugins that are active on the site but absent from `loopress.json`. Premium and other plugins WordPress.org doesn't list are skipped and reported as `pruneSkipped` in `--json` |

The plan lists what will be installed, re-pinned, activated, taken over, or uninstalled:

```console
Pushing plugins to https://example.com

To install (1):
  + contact-form-7 6.0.5
To re-pin (1):
  ~ woocommerce 9.5.0 to 9.4.2
```

Activation follows dependencies: WordPress refuses to activate a plugin while a plugin it requires is inactive, so the push retries it once the others are on. A dependency missing from the site entirely stops the push with its slug, add it with `lps plugin add <slug>`.

**Downgrades** are refused without `--force`: reinstalling older plugin files does not undo database migrations the newer version ran. **Plugins installed outside Loopress** are refused without `--force`, because Composer can't cleanly install over an unmanaged folder. With `--force`, the push replaces them and leaves each one in the state `loopress.json` asks for (active unless pinned `"active": false`). A copy outside the plugin's folder is deleted: on a fresh WordPress, taking over `hello-dolly` installs `wp-content/plugins/hello-dolly/` and removes core's `hello.php`, so the two never coexist.

A `composer.json` of libraries next to `loopress.json` changes nothing here: `lps plugin push` sends the plugins only, and `lps composer push` sends the libraries only. Each push leaves the other's packages as they are on the site.

### `lps plugin add`

```bash
lps plugin add woocommerce                 # pins "latest"
lps plugin add woocommerce --version 9.4.2 # pins an exact version
```

| Flag | Description |
|------|-------------|
| `--version` | Exact version to pin (default `"latest"`) |

`lps plugin add --dry-run` shows what would be written without touching `loopress.json`.

A plugin that requires others (its `Requires Plugins` header, e.g. `dokan-lite` requires `woocommerce`) brings them along: `lps plugin add` reads the dependencies from WordPress.org and adds the missing ones as `"latest"`, transitively. A dependency already in `loopress.json` keeps its pin. If WordPress.org is unreachable, only the plugin itself is added.

### `lps plugin update [slug...]`

Rewrite plugin versions in `loopress.json` to the latest WordPress.org release, for every plugin or only the slugs you name. It never touches the site: run `lps plugin push` afterwards, as usual. `--minor` stays on the current major version and `--patch` on the current minor version, picking the newest stable release that fits. `latest` pins, plugins that are not on WordPress.org and pins already at the newest allowed version are left as they are. `--dry-run` shows the changes without writing them, `--json` lists them (`changes` with slug, from, to and jump, plus `skipped`). Exits non-zero when WordPress.org could not be reached for a plugin.

```console
$ lps plugin update --minor
woocommerce  9.4.2 -> 9.5.1  (minor)

Updated 1 plugin(s) in loopress.json. Run `lps plugin push` to apply.
```

## Related

- [Themes](/themes/), tracked the same way
- [Composer](/composer/), for PHP libraries
- [Rollback and Snapshots](/rollback/)
