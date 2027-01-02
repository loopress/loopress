---
title: ACF
description: ACF field groups, post types, taxonomies and options pages in Git, as JSON files in acf/ managed with lps acf. Field values stay content.
edition: light
---

The `acf` command group lets you version-control [Advanced Custom Fields](https://www.advancedcustomfields.com/) configuration as plain JSON files in Git, in `acf/`: field groups, post types, taxonomies, and options pages.

Requires ACF 6.1 or later to be installed and active on the WordPress site, either ACF PRO or the free [Secure Custom Fields](https://wordpress.org/plugins/secure-custom-fields/) fork. Every `lps acf` command also answers to `lps scf` (`lps scf pull`, `lps scf push`, ...), use whichever matches your plugin. On an older ACF, the commands stop and name the version the site runs. Options pages must be registered with `acf_add_options_page()` for pull/push to see them.

## Quick example

```bash
# 1. Pull ACF configuration from WordPress
lps acf pull

# 2. Edit locally, commit to Git
git add acf/ && git commit -m "feat: add pricing field group"

# 3. Push to WordPress
lps acf push
```

## File format

Each ACF object is stored as one file, named `{key}.json`, in a subdirectory per type:

```
acf/
  field-groups/
    group_pricing.json
    group_homepage.json
  post-types/
    post_type_testimonial.json
  taxonomies/
  options-pages/
```

Files round-trip ACF's own export format untouched, the CLI only reads the `key` field to name the file and identify the object on push.

## Behavior

- **Pull mirrors the site.** Local files with a `key` no longer present on WordPress are removed on pull, so the directory always mirrors the site. See [pull mirrors the site](/concepts/#pull-mirrors-the-site) for the confirmation asked first.
- **Pull keeps your file's form.** In a file you already have, only what changed on the site changes: the settings you left out stay out. A change the CLI cannot apply this way writes ACF's full export instead.
- **Push creates or updates by `key`.** Each object has its own stable `key`, so there is no id or slug matching step like snippets.
- **An object edited while the push runs is not overwritten.** Right before writing each object, the push compares it with the object it read when it started (the one saved for rollback), and WordPress refuses the write if it changes between that read and the write. An object edited on the site meanwhile fails with "changed while this push ran", the others are written. `--overwrite` skips the comparison.
- **A file without a `key` is refused.** `lps acf push` fails that file with `missing or invalid "key"`: the `key` (for example `group_abc123`) is what identifies the object, add it back from `lps acf pull`.
- **A file ACF cannot read is refused.** ACF stops on a PHP error when, for example, `fields` is not a list of fields or `labels` is `null`, and a post type saved that way would stop every page of the site. `lps acf push` fails that file, names the setting to fix, and pushes the others.
- **Active content is stripped on push** from every string of the imported object (field labels, instructions, choices, a Message field's content): those are rendered in the block editor for every user who opens a post using the group, so a `<script>` or `onerror=` handler would otherwise run in an admin session. Benign HTML and plain text are left byte-for-byte unchanged.
- **Every push saves a snapshot**, so `lps acf rollback` puts it back, see [Rollback and Snapshots](/rollback/). If a push prints a snapshot warning, no snapshot was saved and it cannot be rolled back, so check for one before relying on rollback.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--dry-run`, `--json` and `--yes`, each where it applies.

| Command | What it does |
|---------|--------------|
| `lps acf pull [path]` | Pull ACF field groups, post types, taxonomies, and options pages from WordPress and write them as `.json` files, one per object. |
| `lps acf push [path]` | Push `.json` files from a local directory to WordPress. |
| `lps acf list` | Print all ACF objects currently on WordPress, grouped by type. |
| `lps acf diff [path]` | Show what differs between your local ACF objects and a WordPress environment, or between two environments with `--against`. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only acf`). Exits `0` when clean, `1` on drift, `2` when the comparison failed. |
| `lps acf rollback` | Restore ACF objects on WordPress to the snapshot saved automatically before an earlier `lps acf push`. See [Rollback and Snapshots](/rollback/). `--list` shows the snapshots, `--to <id>` picks an older one. |

`pull`, `push` and `diff` take the directory from the `path` argument, else `loopress.json`'s `acfDir`, else `acf`. `acfDir` and its default are relative to `rootDir`, a `path` argument is used as given.

### `--type`

`lps acf pull`, `push` and `list` accept `--type` to limit the command to `field-groups`, `post-types`, `taxonomies` or `options-pages`. Repeatable.

```bash
lps acf pull --type field-groups --dry-run
```

Output of `lps acf list`:

```
field-groups (2):
  group_pricing. Pricing Fields
  group_homepage. Homepage Fields

options-pages (0):
  (none)
```

## In wp-admin

The **Config** tab of the Loopress admin page lists the site's field groups, post types, taxonomies and options pages, read-only.

## Related

- [Query ACF Fields with GraphQL, in Your Own API Route](/cookbook/search-and-data-services/graphql-wordpress-rest-api-route/)
