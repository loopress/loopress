---
title: Snippets
description: Push, pull and list WordPress code snippets from the command line.
edition: full
---

The `snippet` command group puts the PHP, CSS, JS and HTML snippets of a site in Git: one code file and one `.json` sidecar per snippet, in a local directory that you commit like any other code. Not sure a snippet is the right resource? See [Which one to use](/which-one/).

Works with either [WPCode](https://wpcode.com/) or the [Code Snippets](https://wordpress.org/plugins/code-snippets/) plugin. The Loopress WordPress plugin detects whichever one is active on the site, so the CLI commands are the same either way. If the site has neither, add one: `lps plugin add code-snippets` (or `insert-headers-and-footers` for WPCode).

## Quick example

```bash
# 1. Pull snippets from WordPress
lps snippet pull

# 2. Edit locally, commit to Git
git add snippets/ && git commit -m "feat: update price formatter snippet"

# 3. Push to WordPress
lps snippet push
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
| `description` | Optional description shown in the WordPress admin. Left out of the sidecar when empty, and pushed empty when missing. With WPCode, stored as its own editor stores the note: HTML and line breaks kept. |
| `type` | Snippet type: `php`, `css`, `js`, `html`, or `text`. |
| `tags` | Array of tag strings. |
| `active` | Whether the snippet is active (`true` / `false`). A snippet pushed without a sidecar is created inactive, so set `"active": true` for it to run. When Code Snippets refuses to activate it (code that does not run, a function declared twice), the push fails for that snippet and gives the reason: it is saved on the site, inactive. |
| `location` | Where the snippet runs: `everywhere`, `frontend`, `admin`, `header`, `body`, `footer` or `once`. Which values work depends on the snippet plugin and the snippet type. Written on every pull, and by a push that writes the snippet. Left out, it is `everywhere` for PHP, `footer` for HTML, JS and text, and for CSS `frontend` with Code Snippets, `header` with WPCode. A Loopress Full too old to report the snippet plugin gets `header`, which Code Snippets refuses: update it, or set `location`. A WPCode location with no equivalent here (before the content, after a paragraph, a WooCommerce hook...) is not pulled: the pull names the snippet and its location, and `lps diff` leaves it out. A push to that snippet id refuses rather than move it, unless `--overwrite`. |
| `insertMethod` | `auto` (the default) or `shortcode`. |
| `priority` | Execution priority, lower runs earlier. `10` by default. |
| `shortcodeAttributes` | Attribute names the snippet's shortcode accepts, when `insertMethod` is `shortcode`. |

A sidecar holds only these fields (and `$schema`), each with the type above: `"active": "0"` or `"priority": "5"` is refused, and so is a misspelled key (`actve`, `nmae`). A refused snippet is skipped with a warning that names its sidecar, and the push fails at the end, like a sidecar that is not valid JSON.

## Behavior

- **Pull mirrors the site.** Local files following the `<id>-<slug>` naming whose id is no longer on WordPress are removed on pull, so the directory always mirrors the site. See [pull mirrors the site](/concepts/#pull-mirrors-the-site) for the confirmation asked first. Snippets with no name are skipped with a warning, and so is a snippet whose location has no equivalent in `location`.
- **Push updates by id.** If the sidecar `.json` contains an `id`, that snippet is updated by id. If that id doesn't exist in the environment (e.g. a fresh WordPress install), a new snippet is created instead and the local sidecar is updated with the assigned id. Without an `id`, a new snippet is created.
- **A sidecar id is checked** when this machine has no earlier push to that environment (a fresh clone, CI, or ids copied from another site): if the site's snippet at that id has a different name than the local one, the push refuses and names both. Pass `--overwrite` to replace it anyway.
- **WPCode snippets pushed by an older Loopress Full lost their backslashes** (`\d+` in a regex, `App\Models\User`). Update the plugin, then push them again from your files to repair them. Do this before a pull, which would write the stripped code over your files.
- **A push never deletes.** Snippets on the site with no local file (created in wp-admin, for instance) are left in place, and the push names them once. `--prune` deletes them: they are listed first, `--dry-run` shows them, and a push to `production` asks before deleting. In a non-interactive shell that push stops with "Pushing would prune N site snippets but stdin is not a TTY": pass `--yes` to confirm, or leave `--prune` out. With `--prune`, a push whose directory is empty or missing while the site has snippets refuses, and nothing is pruned when a local file could not be read. Deleting the last snippet file removes the directory: the next `lps push` still runs the snippet step when the last push or pull of snippets from this machine to that site saw some, so it names the snippets left running.
- **Files are renamed after a push.** Local files that don't already follow the `<id>-<slug>` naming (a hand-created `demo.php`, or a stale slug after a rename) are renamed on disk to match, the same convention `lps snippet pull` writes. The sidecar of a pushed snippet is written as a pull writes it, so the next pull does not rewrite it, unless the snippet plugin ignores a value: Code Snippets has no `"insertMethod": "shortcode"`, and a pull writes it back without. `$schema` is kept.
- **Files must be UTF-8.** A snippet whose code or sidecar is not valid UTF-8 is left out of the push, which then fails, and `lps validate` reports it.
- **Removing is explicit.** `lps snippet rm` deletes one snippet from WordPress and leaves the local files alone: delete them too, or the next push creates the snippet again.
- **Every push and removal saves a snapshot**, so `lps snippet rollback` puts it back, see [Rollback and Snapshots](/rollback/). If a push prints a snapshot warning, no snapshot was saved and it cannot be rolled back, so check for one before relying on rollback.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--yes`, and `--json` where it applies. All of them take the directory from the `path` argument, else `loopress.json`'s `snippetDir`, else `./snippets`.

| Command | What it does |
|---------|--------------|
| `lps snippet pull [path]` | Download all snippets from WordPress and write them as files. `--dry-run` / `-d` shows what would be written. |
| `lps snippet push [path]` | Upload the snippets of a local directory, see below. |
| `lps snippet list` | Print all snippets currently on WordPress. `--json` outputs raw JSON. |
| `lps snippet diff [path]` | What differs between your local snippets and an environment, or between two environments with `--against`. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only snippet`). Exits `0` in sync, `1` on differences, `2` when the comparison failed. |
| `lps snippet rm <id>` | Delete one snippet by id (see `lps snippet list`). `lps snippet remove` is an alias. `--yes` / `-y` skips the confirmation (required in a non-interactive shell), `--dry-run` / `-d` shows what would be removed. |
| `lps snippet rollback` | Restore the snippets to the snapshot saved before an earlier push. `--list` shows the snapshots, `--to <id>` picks an older one. |

### `lps snippet push`

```bash
lps snippet push [path]
lps snippet push ./wp-snippets --dry-run
```

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be pushed and pruned without making any changes |
| `--prune` | Delete site snippets that have no local file (kept by default; `--no-prune` is accepted) |
| `--yes` / `-y` | Confirm the prune on `production` without asking |
| `--overwrite` | Push over changes made outside Loopress, and over a snippet whose id belongs to a different snippet on the site |

Output of `lps snippet list`:

```
Found 3 snippets:

  42. Price Formatter
     Active: yes
     Tags: woocommerce, formatting
     Description: Formats WooCommerce prices

  17. Redirect Homepage
     Active: no
```

## In wp-admin

Snippets show in the snippet plugin's own list (Code Snippets or WPCode), with a notice once a push has reached the site saying the developer deploys them from the site's code: a change made there to an existing snippet is shown to them at their next deployment, which stops until they decide to keep it or replace it. A snippet deleted there is recreated by the next deployment. The Loopress admin page has no snippets section.

## Related

- [Which one to use](/which-one/)
- [Version Control Your WordPress Code Snippets](/blog/version-control-wordpress-code-snippets/)
