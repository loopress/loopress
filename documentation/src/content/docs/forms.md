---
title: Forms
description: Push, pull and list WordPress forms from the command line.
edition: light
---

The `form` command group lets you version-control forms as plain JSON files in Git.

Requires [WPForms](https://wpforms.com/) to be installed and active on the WordPress site. Other form plugins aren't supported yet.

## Quick example

```bash
# 1. Pull forms from WordPress
lps form pull

# 2. Edit locally, commit to Git
git add forms/ && git commit -m "feat: update contact form"

# 3. Push to WordPress
lps form push
```

## File format

Each form is stored as one file, named `{id}-{slug}.json`, where `{slug}` is the form title lowercased and slugified:

```
forms/
  12-contact-form.json
  17-newsletter-signup.json
```

Files round-trip WPForms' own export format untouched, the CLI only reads `id` to name the file and `settings.form_title` to display the form.

## Behavior

- **Pull mirrors the site.** Local files with an id no longer present on WordPress are removed on pull. See [pull mirrors the site](/concepts/#pull-mirrors-the-site) for the confirmation asked first. Forms with no id are skipped with a warning.
- **Push matches by `id`.** If a local id doesn't exist on the target site (a fresh install), a new form is created and the local file is renamed to match the assigned id.
- **Notifications and confirmations are left alone by default.** They decide where every submission is emailed and what the visitor sees, so a stray push must not redirect them. `--allow-notifications` pushes them too, and then validates recipient addresses and requires the sender address on the site's own domain.
- **Active content is never pushed, and never dropped silently.** WPForms shows field labels, descriptions and HTML fields on the public form, so the site strips `<script>` and `<style>` blocks, `on*=` event handlers and `javascript:` links from every string it stores. A push that would strip something refuses, naming the form, each field (`fields.3.code`) and what would go; `--overwrite` pushes it stripped. `lps form diff` warns about each such file, and compares it as the site would store it, so a form the site still holds unstripped shows the removal.
- **A form edited while the push runs is not overwritten.** Right before writing each form, the push compares it with the form it read when it started (the one saved for rollback), and WordPress refuses the write if the form changes between that read and the write. A form saved in the WPForms builder meanwhile fails with "changed while this push ran", the other forms are written. `--overwrite` skips the comparison.
- **Every push saves a snapshot**, so `lps form rollback` puts it back, see [Rollback and Snapshots](/rollback/). If a push prints a snapshot warning, no snapshot was saved and it cannot be rolled back, so check for one before relying on rollback.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--json`, and `--yes` where it applies.

| Command | What it does |
|---------|--------------|
| `lps form pull [path]` | Download all forms from WordPress and write them as `.json` files, one per form. |
| `lps form push [path]` | Upload `.json` files from a local directory to WordPress. |
| `lps form list` | Print all forms currently on WordPress. |
| `lps form diff [path]` | Show what differs between your local forms and a WordPress environment, or between two environments with `--against`. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only form`). Exits `0` in sync, `1` on drift, `2` when the comparison failed. |
| `lps form rollback` | Restore forms on WordPress to the snapshot saved automatically before an earlier `lps form push`. See [Rollback and Snapshots](/rollback/). `--list` shows the snapshots, `--to <id>` picks an older one. |

### `lps form pull`

Download all forms from WordPress and write them as `.json` files, one per form.

```bash
lps form pull [path]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./forms` (or `loopress.json`'s `formDir`) | Local directory where forms are written |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be written without touching the filesystem |

Local files with an id no longer present on WordPress are removed on pull, so the directory always mirrors the site. See [pull mirrors the site](/concepts/#pull-mirrors-the-site) for the confirmation asked first. Forms with no id are skipped with a warning.

**Example:**

```bash
lps form pull --dry-run
```

### `lps form push`

Upload `.json` files from a local directory to WordPress. Each form is matched by its `id`; if a local id doesn't exist on the target site (e.g. a fresh install), a new form is created instead and the local file is renamed to match the assigned id.

```bash
lps form push [path]
```

By default a push does **not** touch a form's notification or confirmation settings on the server: those decide where every submission is emailed and what the visitor sees, so a stray push must not be able to redirect them. Pass `--allow-notifications` to push those sections too; recipient addresses are then validated and the sender address must be on the site's own domain.

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./forms` (or `loopress.json`'s `formDir`) | Local directory to read `.json` files from |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be pushed without making any changes |
| `--allow-notifications` | Also push each form's notification and confirmation settings (recipients, sender, messages) |
| `--overwrite` | Push even when the site would strip active content from a form, or over changes made on the site outside Loopress |

**Example:**

```bash
lps form push ./forms
```

### `lps form list`

Print all forms currently on WordPress.

```bash
lps form list
```

| Flag | Description |
|------|-------------|
| `--json` | Output raw JSON instead of formatted text |

**Example output:**

```
Forms (2):
  12. Contact Form
  17. Newsletter Signup
```

## Related

- [Which one to use](/which-one/)
- [Rollback and Snapshots](/rollback/)
