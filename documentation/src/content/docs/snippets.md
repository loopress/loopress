---
title: Snippets
description: Push, pull and list WordPress code snippets from the command line.
edition: full
---

The `snippet` command group lets you version-control PHP snippets as plain files in Git. Each snippet is stored as a code file alongside a `.json` sidecar in a local directory that you commit like any other code.

Works with either [WPCode](https://wpcode.com/) or the [Code Snippets](https://wordpress.org/plugins/code-snippets/) plugin. The Loopress WordPress plugin detects whichever one is active on the site, so the CLI commands are the same either way. If the site has neither, add one: `lps plugin add code-snippets` (or `insert-headers-and-footers` for WPCode).

## Typical workflow

```bash
# 1. Download existing snippets from WordPress
lps snippet pull

# 2. Edit locally, commit to Git
git add snippets/ && git commit -m "feat: update price formatter snippet"

# 3. Deploy back to WordPress
lps snippet push
```

## Commands

Every command below also accepts the [common flags](/concepts/#common-flags): `--env`, `--yes`, and `--json` where it applies.

### `lps snippet pull`

Download all snippets from WordPress and write them as `.php` files.

```bash
lps snippet pull [path]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./snippets` (or `loopress.json`'s `snippetsDir`) | Local directory where snippets are written |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be written without touching the filesystem |

Local files following the `<id>-<slug>` naming whose id is no longer on WordPress are removed on pull, so the directory always mirrors the site. See [pull mirrors the site](/concepts/#pull-mirrors-the-site) for the confirmation asked first. Snippets with no name are skipped with a warning.

**Example:**

```bash
lps snippet pull ./wp-snippets --dry-run
```

---

### `lps snippet push`

Upload `.php` files from a local directory to WordPress.

- If the sidecar `.json` contains an `id`, that snippet is updated by ID.
- If that id doesn't exist on the target site (e.g. a fresh WordPress install), a new snippet is created instead and the local sidecar is updated with the assigned id.
- Otherwise, a new snippet is created.
- A sidecar id is checked when this machine has no earlier push to that environment (a fresh clone, CI, or ids copied from another site): if the site's snippet at that id has a different name than the local one, the push refuses and names both. Pass `--overwrite` to replace it anyway.
- A push never deletes: snippets on the site with no local file (created in wp-admin, for instance) are left in place, and the push names them once. `--prune` deletes them: they are listed first, `--dry-run` shows them, and a push to `production` asks before deleting. `lps snippet rm <id>` deletes one. With `--prune`, a push whose directory is empty while the site has snippets refuses, and nothing is pruned when a local file could not be read.

After a push, local files that don't already follow the `<id>-<slug>` naming (a hand-created `demo.php`, or a stale slug after a rename) are renamed on disk to match, the same convention `lps snippet pull` writes.

```bash
lps snippet push [path]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./snippets` (or `loopress.json`'s `snippetsDir`) | Local directory to read snippet files from |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be pushed and pruned without making any changes |
| `--prune` | Delete site snippets that have no local file (kept by default; `--no-prune` is accepted) |
| `--yes` / `-y` | Confirm the prune on `production` without asking |
| `--overwrite` | Push over changes made outside Loopress, and over a snippet whose id belongs to a different snippet on the site |

**Example:**

```bash
lps snippet push ./wp-snippets
```

---

### `lps snippet list`

Print all snippets currently on WordPress.

```bash
lps snippet list
```

| Flag | Description |
|------|-------------|
| `--json` | Output raw JSON instead of formatted text |

**Example output:**

```
Found 3 snippets:

  42. Price Formatter
     Active: yes
     Tags: woocommerce, formatting
     Description: Formats WooCommerce prices

  17. Redirect Homepage
     Active: no
```

---

### `lps snippet diff`

Show what differs between your local snippets and a WordPress environment, or between two environments with `--against`. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only snippet`).

```bash
lps snippet diff [path]
lps snippet diff --env staging --against production
```

Exits `0` in sync, `1` on drift, `2` when the comparison failed.

---

### `lps snippet rm`

Delete one snippet from WordPress by id (see `lps snippet list`). Local files are not touched: delete them too, or the next push creates the snippet again. Saves a snapshot first, so `lps snippet rollback` puts it back: see [Rollback and Snapshots](/rollback/).

```bash
lps snippet rm <id>
```

`lps snippet remove` is an alias. `--yes` / `-y` skips the confirmation (required in a non-interactive shell), `--dry-run` / `-d` shows what would be removed.

---

### `lps snippet rollback`

Restore snippets on WordPress to the snapshot saved automatically before an earlier `lps snippet push`. See [Rollback and Snapshots](/rollback/).

```bash
lps snippet rollback            # the most recent snapshot
lps snippet rollback --list     # available snapshots
lps snippet rollback --to <id>  # an older one
```

## File format

:::tip
PHP snippets call WordPress functions from a repo where WordPress isn't installed. Set up [WordPress stubs](/editor-setup/) once to get autocomplete and static analysis in your editor.
:::

Each snippet is stored as two files in the snippets directory: a code file and a `.json` sidecar that holds the metadata. Files are named `{id}-{slug}.{ext}`, where `{slug}` is the snippet name lowercased and slugified.

```
snippets/
  42-price-formatter.php
  42-price-formatter.json
  17-redirect-homepage.php
  17-redirect-homepage.json
  11-custom-login-logo.css
  11-custom-login-logo.json
```

### Sidecar files

`lps snippet pull` writes a `.json` sidecar next to each snippet file. The sidecar holds the metadata that `lps snippet push` uses to identify and configure the snippet on WordPress.

```json
{
  "id": 42,
  "name": "Price Formatter",
  "type": "php",
  "active": true,
  "description": "Formats WooCommerce prices",
  "tags": ["woocommerce", "formatting"]
}
```

### Supported fields

| Field | Description |
|-------|-------------|
| `id` | WordPress snippet ID. Used by `push` to update the correct snippet. |
| `name` | Snippet title in WordPress. Takes precedence over the filename. |
| `description` | Optional description shown in the WordPress admin. |
| `type` | Snippet type: `php`, `css`, `js`, `html`, or `text`. |
| `tags` | Array of tag strings. |
| `active` | Whether the snippet is active (`true` / `false`). A snippet pushed without a sidecar is created inactive, so set `"active": true` for it to run. |
| `location` | Where the snippet runs: `everywhere`, `frontend`, `admin`, `header`, `body`, `footer` or `once`. Which values work depends on the snippet plugin and the snippet type. Written on every pull. |
| `insertMethod` | `auto` (the default) or `shortcode`. |
| `priority` | Execution priority, lower runs earlier. `10` by default. |
| `shortcodeAttributes` | Attribute names the snippet's shortcode accepts, when `insertMethod` is `shortcode`. |

## Related

- [Version Control Your WordPress Code Snippets](/blog/version-control-wordpress-code-snippets/)
