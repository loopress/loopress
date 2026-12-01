---
title: Single-Page Apps CLI
description: Push, pull, list and remove single-page app bundles from the command line.
edition: full
---

The `app` command group syncs built single-page app bundles between a local `apps/` directory and WordPress. Each subdirectory of `apps/` is one app: a `loopress.app.json` plus a built `dist/` folder.

These commands are separate from the aggregate `lps push` / `lps pull` / `lps promote`, which do not sync apps: apps have their own build step, so you deploy them explicitly with `lps app push`.

## The local directory

`push` and `pull` operate on one local directory, resolved the same way:

1. The `path` argument, if given (`pull` only)
2. The `appDir` key in the project's `loopress.json`, if set
3. `./apps`, the default

## Typical workflow

```bash
# install the app's dependencies, once (Loopress never installs them)
npm --prefix apps/search install

# build and ship it (only files whose content changed are uploaded, then one atomic commit)
lps app push search

# in a page:  [loopress_app name="search"]
```

## Commands

Every command below also accepts the [common flags](/concepts/#common-flags): `--env`, `--json`, and `--yes` where it applies.

### `lps app push`

Build and upload the bundle for one app, or every app in the directory when `name` is omitted.

When the app directory has a `package.json` with a `build` script, the push runs it first (`<pm> run build` in the app directory), on a `--dry-run` too so the preview diffs a fresh `dist/`. The package manager comes from the `packageManager` field, else from the nearest lockfile up to the repository root (`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `package-lock.json`), else npm. A failing build fails that app with the end of the build output, and nothing is uploaded. Without a `build` script, `dist/` is pushed as is.

The push then builds a manifest of `dist/` (sha256 per file), asks the site which files it already has, uploads only the differences, then commits the new build in one step. The front end keeps serving the old build until that commit lands.

```bash
lps app push [name]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `name` | every app in `appDir` | Push only this app |

| Flag | Description |
|------|-------------|
| `--no-build` | Skip the `build` script and push `dist/` as is, for a CI that already built in an earlier step |
| `--dry-run` / `-d` | List what would be uploaded and committed without touching the site |
| `--yes` / `-y` | Skip the confirmation prompt shown when the target environment is named `production` |
| `--json` | Print the result as JSON (`{ pushed: [{ name, buildId, uploaded }], status }`) |

Pushing never deletes anything on WordPress. A build that fails to upload or commit leaves the previous build serving.

Every real push also saves a [snapshot](/rollback/) for `lps app rollback`, with a copy of the bundles it sent and of the builds it replaced. Before uploading, the push reads the build it replaces from an earlier snapshot of this machine or, when none has it (a build pushed from CI or another machine), from the site: only the files the new build overwrites or drops are downloaded. When the site cannot give that build back, or when both builds take more than 25 MB, the push still succeeds and says so: a rollback that needs those files refuses before changing anything, undo the push by checking out the previous build in Git and pushing again.

### `lps app rollback`

Put back the builds the last `lps app push` replaced: the CLI uploads the files of the previous build, then commits it, so a file the push changed or removed comes back and one it added leaves the build (it stays on disk for one more generation, like every replaced file on a deploy). See [Rollback](/rollback/) for `--list`, `--to` and `--dry-run`.

```bash
lps app rollback
```

The rollback uploads each app's previous build from the snapshot and commits it, and removes the apps the push created (`--dry-run` lists them). An app that existed before the push, or was created since by someone else, is never removed. When the snapshot has no full copy of a build to put back (see the size limit above), the rollback refuses, says why, and changes nothing.

### `lps app pull`

Download every committed app into `apps/<name>/dist/`, writing a `loopress.app.json` alongside. When the app already has a `loopress.app.json`, its files go into its `assetsDir` and its local-only settings (`assetsDir`, `entry`) are kept: only `name`, `mountSelector`, `routing` and `crossOrigin` are refreshed from the site.

```bash
lps app pull [path]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./apps` (or `loopress.json`'s `appDir`) | Local directory to write into |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be written and removed without touching the filesystem |
| `--yes` / `-y` | Skip the confirmation asked before removing local app directories |
| `--json` | Print the result as JSON (`{ pulled, orphans, status }`) |

Local app directories (a folder with a `loopress.app.json`) whose app no longer exists on the site are removed on pull, so the directory mirrors what is deployed. In a terminal the list is shown and confirmed first; in scripts and CI they are removed with a warning.

### `lps app list`

Print the apps currently deployed, with their build id, file count and total size. An app that was uploaded but never committed is flagged.

```bash
lps app list
```

| Flag | Description |
|------|-------------|
| `--json` | Output the raw apps array instead of formatted text |

```
Apps (1):
  search
     Build:  9f2a1c7b4e10
     Files:  22 files, 2.44 MB
     Deployed: 2026-08-30T12:00:00+00:00
```

### `lps app rm`

Delete an app's bundle from `wp-content/loopress/apps/` and unregister its shortcode. Local files are left untouched. Saves a snapshot first, so `lps app rollback` puts it back: see [Rollback and Snapshots](/rollback/).

```bash
lps app rm <name>
```

| Argument | Default | Description |
|----------|---------|-------------|
| `name` | _(required)_ | The app to remove from WordPress |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Report what would be deleted without touching the site |
| `--yes` / `-y` | Skip the confirmation prompt (and the extra one shown for a `production` environment) |
| `--json` | Print the result as JSON (`{ name, deleted, status }`) |

## File format

```
apps/
  search/
    loopress.app.json
    dist/
      index.html
      assets/index-9a597e0d.js
      assets/index-51910369.css
```

`dist/` is your bundler's output, unchanged. `loopress.app.json` holds a few optional settings, all documented in the [overview](/apps/). The push derives the entry scripts and styles from `dist/index.html`; if there is no `index.html`, add an explicit `entry` object to `loopress.app.json`.

:::caution
Client-side routing must run in hash mode. History-mode routing needs a server rewrite that Loopress does not set up.
:::
