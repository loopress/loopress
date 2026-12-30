---
title: Composer CLI
description: Sync composer.json and composer.lock between your local machine and WordPress without SSH.
edition: full
---

The `composer` command group lets you synchronize your Composer setup with a WordPress server. This is useful when you manage PHP dependencies locally (or with Loopress Full) and need to keep remote environments in sync.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--yes`, and `--json` where it applies.

### `lps composer init`

Create a `composer.json` in your project for the PHP libraries your code needs (a PDF library for an API route, a QR code generator for a hook). Run it once, at the path resolved from `rootDir` in `loopress.json`. The file holds the libraries only (an empty `require`): no `composer/installers`, no `allow-plugins`, no `installer-paths`, the server adds what it needs.

```bash
lps composer init
```

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show where the file would be written without creating it |

**`loopress.json` is what WordPress sees (plugins, themes, their active state). `composer.json` is what your PHP code needs (libraries).** A `wpackagist-plugin/*` or `wpackagist-theme/*` entry in `composer.json` is an error, with the block to paste in `loopress.json`: see [plugins](/plugins/) and [themes](/themes/). If the file already exists, `lps composer init` asks before overwriting, and does nothing in a non-interactive terminal.

---

### `lps composer push`

Upload `composer.json` to WordPress and run Composer on the server to resolve and install the dependencies.

```bash
lps composer push
```

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be sent, and the libraries it would remove, without making any changes |
| `--yes` / `-y` | Confirm the removal of libraries without asking |

Only `require` is sent to a remote site. `require-dev` is sent for the `local` environment only, like `composer install --no-dev` on a production server, and the site keeps it as `require-dev`: a pull gives it back there, never merged into `require`.

The site enforces it too: it installs `require-dev` only when its own environment type (`WP_ENVIRONMENT_TYPE`, `wp_get_environment_type()`) is `local`. A push that carries `require-dev` to a site reporting another type, `production` when nothing is set, is refused with the type named. Set it with `define( 'WP_ENVIRONMENT_TYPE', 'local' );` in `wp-config.php`.

The push reads the site's `composer.json` first and lists the libraries it will remove (the ones the site has and your file no longer declares), in a dry run too. It asks for confirmation before removing any, in a terminal; without one, it stops unless you pass `--yes`. A `composer.json` with no `require` key while the site has libraries is refused, naming the key: a misspelled `require` would otherwise remove them all. To remove every library on purpose, write `"require": {}`. Only the libraries are sent: the plugins and themes already on the site, declared in `loopress.json`, are left as they are.

The server always resolves `composer.json` itself, against its own Packagist and WPackagist repositories. It never installs from an uploaded `composer.lock`: a hand-crafted lock could point package downloads at arbitrary hosts, so the plugin stays the sole authority on where dependencies come from. Pin exact versions in `composer.json` if you need a specific build.

If a local `composer.lock` is present it is still sent, but only so the server can report which of your pinned versions its own resolution moved. The command prints that drift and tells you to run `lps composer pull` to bring the server-resolved `composer.lock` back down.

Once Composer is done, the command checks, in a new request, which file serves the classes of each library. When another plugin's copy answers first, it prints a warning naming the plugin and both versions, see [Other plugins' copies of a library](/composer/#other-plugins-copies-of-a-library). The push still succeeds.

The command waits for the server-side Composer run to finish, up to 10 minutes. A cold run with many packages can take a while: this is expected. If the call does time out, Composer may still be running on the server, so check the site before retrying.

**Example output:**

```console
Pushing composer.json (3 packages) to https://example.com
  + composer.lock sent for drift comparison (the server resolves versions from composer.json)
Running Composer on the server, this can take a few minutes...
Composer run completed on the server.

The server resolved 1 package to a different version than your local composer.lock:
  monolog/monolog: 3.5.0 -> 3.7.0
Run `lps composer pull` to update your local composer.json and composer.lock.
```

---

### `lps composer rollback`

When the site's `composer.json` and `composer.lock` already match yours (the comparison `lps diff` makes), the push does not run Composer and saves no snapshot; `--force` still runs it. Every other real `lps composer push` saves a [snapshot](/rollback/) of the site's `composer.json` and `composer.lock`. `lps composer rollback` puts the earlier `composer.json` back and runs Composer on it, so a package the push added is uninstalled and one it removed is reinstalled.

The server never installs from a lock the CLI sends (it would let a crafted lock download code from any host), so the earlier `composer.lock` is not replayed: Composer resolves the earlier `composer.json` again, and the rollback lists every package that resolved to another version than the snapshot's lock. Pin exact versions in `composer.json` when you need them back exactly.

A rollback that downgrades a package warns, in `--dry-run` too, and needs `--force`: a downgrade does not undo the database migrations the newer version ran.

```bash
lps composer rollback --dry-run
lps composer rollback --force
```

---

### `lps composer pull`

Download `composer.json` from the WordPress server, plus `composer.lock` when the server has one, to your local directory.

```bash
lps composer pull
```

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be written without touching the filesystem |

The files are written to the path resolved from `rootDir` in `loopress.json` (defaults to the current directory). A site that has never had dependencies pushed has no `composer.lock` yet, so only `composer.json` is written in that case. A site with no dependencies at all and no `composer.lock` has nothing to track: nothing is written and your local files are left as they are.

:::note[Plugins and themes stay out of `composer.json`]
`lps composer pull` overwrites your local `composer.json` with the copy stored on the server, minus the `wpackagist-plugin/*` and `wpackagist-theme/*` entries: those belong in `loopress.json`, written by `lps plugin pull` and `lps theme version pull`.
:::

---

`lps diff` compares `composer.json` and `composer.lock` without the PHP platform pin (`config.platform.php`, `platform-overrides`), the Composer version and the packages' `time` and `published-time`: they are set per site, so two sites on different PHP patch versions are not reported as drift.

### Typical workflow

```bash
# 1. Add a dependency locally
composer require tecnickcom/tcpdf

# 2. Push the updated composer.json and lock to the server
lps composer push

# 3. Pull the lock back if the server resolved it differently
lps composer pull
```

### Relation to the WordPress plugin

The `lps composer push` command uses the same REST endpoint (`/wp-json/loopress/v1/composer/sync`) as Loopress Full's [Admin UI](/composer/admin-ui/) panel. Both tools write to `wp-content/loopress/`. You can use either depending on your workflow: the admin panel for interactive installs, the CLI for scripted or CI deployments.
