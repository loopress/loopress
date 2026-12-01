---
title: REST routes CLI
description: Deploy custom WordPress REST API endpoints from version-controlled PHP files.
edition: full
---

The `route` command group lets you version-control custom WordPress REST API endpoints as plain PHP files in Git. Each file becomes one REST route on the site, no other plugin required. See [Writing REST Routes](/routes/routes/) for everything a REST route file can do: request handling, responses, authentication, CORS, and the security model.

`lps api` was renamed `lps route`: the old name still works and prints a warning, and will be removed at 1.0. Likewise `--only api` and `--skip api` became `route`, and the `apiDir` key of `loopress.json` became `routeDir` (default `routes/`, was `api/`). The old key and an existing `api/` directory are still read, with a warning, when the new ones are absent.

Once deployed, every REST route file shows up in the **API** tab of the plugin's [admin UI](/routes/admin-ui/).

## Typical workflow

```bash
# 1. Download existing REST route files from WordPress
lps route pull

# 2. Edit locally, commit to Git
git add routes/ && git commit -m "feat: add webhook endpoint"

# 3. Deploy back to WordPress
lps route push
```

## The local directory

`pull`, `push`, `diff` and `rollback` each operate on one local directory, resolved the same way:

1. The `path` argument, if given
2. The `routeDir` key in the project's `loopress.json`, if set
3. `./api`, the default

## Commands

Every command below also accepts the [common flags](/concepts/#common-flags): `--env`, `--yes`, and `--json` where it applies.

### `lps route pull`

Download all custom REST route files from WordPress and write them as `.php` files, one per route.

```bash
lps route pull [path]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./api` (or `loopress.json`'s `routeDir`) | Local directory where REST route files are written |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be written without touching the filesystem |

Local `.php` files whose route no longer exists on WordPress are removed on pull, so the directory always mirrors the site. See [pull mirrors the site](/concepts/#pull-mirrors-the-site) for the confirmation asked first. `--dry-run` announces them ahead of time. Files without the `.php` extension are never touched.

The files you receive are exactly the source you (or a teammate) pushed: the [`ABSPATH` guard](/routes/routes/#where-files-live-on-the-server) the plugin injects at deploy time is stripped before the file is sent back, so pulls never introduce noise in your Git diffs.

**Example:**

```bash
lps route pull --dry-run
```

---

### `lps route push`

Upload `.php` files from a local directory to WordPress. Each file is matched by filename: pushing `hello-world.php` creates or overwrites the REST route file of the same name on the site.

```bash
lps route push [path]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./api` (or `loopress.json`'s `routeDir`) | Local directory to read `.php` files from |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be pushed without making any changes |
| `--no-prune` | Keep REST route files on WordPress that have no local counterpart (by default push deletes them) |
| `--yes` / `-y` | Skip the confirmation prompt when pushing to `production` (required in a non-interactive shell) |

What push does, and deliberately does not do:

- **Files are validated before anything is written.** The CLI rejects filenames that aren't lowercase kebab-case with an explicit message, and the plugin rejects files with a malformed `declare(strict_types=1);` line, zero or more than one class declared, or a class name that collides with WordPress core, another active plugin, or another `routes/` file. Invalid PHP syntax is also rejected (returning the parse error) when the server can run the check; where it's unavailable (no PHP CLI binary, `exec` disabled), the push succeeds and a broken file is instead caught later, when `RouteLoader` tries to load it. See [Writing REST Routes](/routes/routes/#anatomy-of-a-route-file) for the exact rules.
- **The namespace goes first.** `api.namespace` in [`loopress.json`](/loopress-json/#api) (default `loopress-api/v1`) is validated before anything is written, then sent to the site before the routes. A malformed value or `loopress/v1` stops the push with nothing changed. `--dry-run` only says whether it would change. `lps route pull` writes the site's namespace back into `loopress.json` when it differs.
- **All or nothing.** Every file is checked locally first, then the whole set goes to WordPress in one request, which stages every file and swaps them into place together. If any file is refused (a syntax error, a class collision, a file changed on the site since the push started), WordPress is left unchanged and the command says "Push failed, nothing was changed".
- **Public routes are called out.** A pushed route that declares `#[Permission(public: true)]` gets a warning: it runs for anyone, with no authentication. The push still succeeds; see [the blast radius of a public route](/routes/routes/#the-blast-radius-of-a-public-route).
- **The directory is mirrored.** A REST route file on WordPress with no local counterpart is deleted, in the same all-or-nothing request as the push, so a route removed from the repo stops being reachable. Each one is listed (`Pruned: <name>`, also in `--dry-run` and `--json`), and a file under a path the environment [excludes](/loopress-json/) is kept. The push refuses to prune, naming the path, when the local directory is missing or holds no `.php` file. On `production` it asks for confirmation first, and refuses in a non-interactive shell without `--yes`. [`lps route rollback`](/rollback/) mirrors the push: it re-creates a pruned route and deletes a route file the push added (listed first, `--yes` skips the prompt). Pass `--no-prune` to keep the extra routes.

**Example:**

```bash
lps route push ./api
lps route push --no-prune     # keep routes that are only on the site
```

---

### `lps route list`

Print all custom REST route files currently on WordPress.

```bash
lps route list
```

| Flag | Description |
|------|-------------|
| `--json` | Output raw JSON (filename, full file content, and `public` per route) instead of formatted text |

A route that runs with no authentication (`#[Permission(public: true)]`) is badged `[PUBLIC]`, with a warning after the list. See [the blast radius of a public route](/routes/routes/#the-blast-radius-of-a-public-route).

**Example output:**

```
Found 2 REST route files:

  hello-world
  open-webhook  [PUBLIC]

 »   Warning: [PUBLIC] routes run for anyone, with no authentication. Review them.
```

---

### `lps route diff`

Show what differs between your local REST route files and a WordPress environment, or between two environments with `--against`. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only api`).

```bash
lps route diff [path]
lps route diff --env staging --against production
```

Exits `0` in sync, `1` on drift, `2` when the comparison failed.

---

### `lps route rollback`

Restore REST route files on WordPress to the snapshot saved automatically before an earlier `lps route push`. See [Rollback and Snapshots](/rollback/).

```bash
lps route rollback            # the most recent snapshot
lps route rollback --list     # available snapshots
lps route rollback --to <id>  # an older one
```

---

### `lps route rm`

Delete one REST route file from WordPress. This is the only way to take a route off the server through the CLI: REST route files live under `wp-content/`, outside the plugin directory, so deactivating the plugin does not remove them. Saves a snapshot, so `lps route rollback` puts it back: see [Rollback and Snapshots](/rollback/).

```bash
lps route rm <filename>
```

`lps route remove` is an alias.

| Argument | Description |
|----------|-------------|
| `filename` | The route slug without `.php`, e.g. `hello-world` or `invoice-pdf/[order_id]` |

| Flag | Description |
|------|-------------|
| `--yes` / `-y` | Skip the confirmation prompt (required in a non-interactive shell) |
| `--dry-run` / `-d` | Show what would be removed without deleting anything |

**Example:**

```bash
lps route rm legacy-webhook
lps route rm legacy-webhook --yes   # in CI
```

## File format

Each file is named `{slug}.php` and declares exactly one class, named however you like, with one public method per HTTP verb:

```php
<?php

declare(strict_types=1);

class HelloWorld
{
    public function get(): array
    {
        return ['message' => 'Hello, world!'];
    }
}
```

Pushed, this answers at `/wp-json/loopress-api/v1/hello-world`.

That's the shape; the full reference lives in [Writing REST Routes](/routes/routes/): reading the request, response types and status codes, opening up a route with `permission()`, CORS via `headers()`, the configurable namespace, using Composer packages, and how broken files are isolated.
