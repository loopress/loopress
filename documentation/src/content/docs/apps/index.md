---
title: Single-Page Apps
description: Single-page apps in Git, one folder per app in apps/, whose built bundle lps app ships to WordPress. Loopress never installs dependencies.
edition: full
---

With the `app` command group, you version-control a front-end application (Vue, React, Svelte, anything that builds to static files) alongside the rest of your WordPress config, one folder per app in `apps/`, ship its built output to the site over the REST API, and drop it into a page with a shortcode.

Loopress ships the **build output**. When the app has a `package.json` with a `build` script, `lps app push` runs it first with the app's own package manager (read from `packageManager`, else from the nearest lockfile, else npm), so a forgotten rebuild never ships a stale `dist/`. Without a `build` script, the `dist/` folder is pushed as is. Loopress never installs dependencies: run the install yourself once.

Not sure an app is the right resource? See [Which one to use](/which-one/).

## Quick example

```
apps/
  search/
    loopress.app.json      # a few optional settings
    dist/                  # your build output, this is what gets pushed
      index.html
      assets/
        index-9a597e0d.js
        index-51910369.css
```

```bash
# 1. install the app's dependencies, once
npm --prefix apps/search install

# 2. build and ship the bundle to WordPress (only changed files are uploaded)
lps app push search

# 3. mount it in a page
[loopress_app name="search"]
```

The shortcode enqueues the app's content-hashed entry files and prints the mount point the SPA attaches to:

```html
<div id="loopress-app-search" data-loopress-app="search"></div>
```

## File format

```
apps/
  search/
    loopress.app.json      # a few optional settings
    dist/                  # your build output, this is what gets pushed
      index.html
      assets/
        index-9a597e0d.js
        index-51910369.css
```

Each subdirectory of the apps directory is one app: a `loopress.app.json` plus a built `dist/` folder. The directory is resolved the same way for `push` and `pull`:

1. The `path` argument, if given (`pull` only)
2. The `appDir` key in the project's `loopress.json`, if set
3. `./apps`, the default

`dist/` is your bundler's output, unchanged. The push derives the entry scripts and styles from `dist/index.html`; if there is no `index.html`, add an explicit `entry` object to `loopress.app.json`. The entry must be an ES module: a push without a `<script type="module">` entry is refused ("No `<script type="module">` entry found for app").

### `loopress.app.json`

Every field is optional.

| Field | Default | Notes |
|-------|---------|-------|
| `name` | the directory name | the app's name on the site: lowercase letters, digits and hyphens, one folder per name |
| `assetsDir` | `dist` | build output directory, relative to the app directory |
| `mountSelector` | `#loopress-app-<name>` | the element id the shortcode renders and your app mounts on |
| `routing` | `hash` | only `hash` is supported (see below) |
| `entry` | read from `dist/index.html` | `{ "scripts": [...], "styles": [...] }`, only needed when there is no `index.html` |
| `crossOrigin` | unset | `"same-origin"` or `"same-site"`: stops other sites from embedding the app's files (see below) |

#### Keeping other sites from embedding your app

By default, any website can load your app's files straight from your server with `<script src="https://your-site/wp-content/loopress/apps/<name>/...">`. Set `crossOrigin` to stop that:

```json
// apps/search/loopress.app.json
{ "crossOrigin": "same-origin" }
```

On the next `lps app push`, the plugin writes an `.htaccess` in the app's folder that sends `Cross-Origin-Resource-Policy: same-origin` (or `same-site`) with every file, and browsers then refuse to load them from another site. Remove the setting and push again to lift it.

- **`same-origin`** allows only your site's exact domain. **`same-site`** also allows its subdomains, for example `cdn.your-site.com`.
- **CDN on another domain.** If a CDN rewrites your asset URLs to a different domain (for example `*.b-cdn.net`), browsers will refuse the app's CSS and images too. Leave `crossOrigin` unset in that case.
- **It does not hide the code.** Anything a browser runs can be downloaded and copied. The setting only stops other sites from using your server to run it.
- **Apache and LiteSpeed only.** nginx ignores `.htaccess`: add the header for `wp-content/loopress/apps/<name>/` in the server config instead.
- **Plugin version.** An older Loopress plugin commits the build but ignores the setting; `lps app push` warns you when that happens.
- **Your own rules win.** If `apps/<name>/.htaccess` on the server does not start with `# Loopress:`, Loopress leaves it untouched and `lps app push` warns that the setting was not applied.

### Talking to WordPress from the app

The shortcode exposes a small config object on the page, named `loopressApp_<name>` (hyphens become underscores):

```js
// window.loopressApp_search
{
  name: 'search',
  mount: '#loopress-app-search',
  base: 'https://example.com/wp-content/loopress/apps/search/',
  buildId: '9f2a1c7b4e10',
  restUrl: 'https://example.com/wp-json/',
  restNonce: 'a1b2c3d4e5',
}
```

`base` is the absolute URL the bundle is served from: use it to resolve a `public/` asset referenced from rendered markup (`base + 'icon.svg'`) that the bundler does not rewrite. Pair `restUrl` / `restNonce` with a [REST route](/routes/) for the search endpoint itself.

## Behavior

Pushing never removes another app on the site, and a build that fails to upload or commit leaves the previous build serving. Two apps pushed at the same moment take turns: the second commit waits up to 10 seconds, then fails and asks to try again.

### Constraints

- **Hash routing only.** `vue-router` / React Router must run in hash mode (`/page#/route`). History-mode routing needs a server rewrite rule that would collide with WordPress permalinks and other plugins, so it is refused for now rather than half-supported.
- **Content-hashed filenames.** Vite and webpack do this by default (`index-9a597e0d.js`). It is what makes a new push bust every cache; the enqueue version is also set to the build id.
- **Static assets only.** `.php` and other server-executable files are rejected on push: the bundle is served straight off `wp-content/`.
- **Per-file size limit.** A single file over 8 MB is rejected (raise it with the `loopress_app_max_asset_bytes` filter). A typical search-page bundle is 1 to 3 MB total and well under this.
- **One generation of grace.** On push, files from the immediately previous build are kept so a visitor mid-session does not 404 on a lazy chunk. Older builds are removed. [`lps app rollback`](#lps-app-rollback) puts back the build before the last push from your machine, wherever that build was pushed from, when the push was under the snapshot size limit, and removes an app the push created.
- **One push at a time per app.** Concurrent `lps app push` (or a push racing a `lps app rm`) for the *same* app are not serialized: the asset cleanup and the state write are separate steps. Pushes of different apps are independent. Run one push per app at a time, which is the normal case for a CI pipeline.
- **Part of `lps push` and `lps diff`, not of `lps pull`.** `lps push` runs the same step as `lps app push`, build included, right before pages (a page embeds an app with a shortcode), so a CI that runs `lps push` ships the build of the commit for every app that declares a `build` script (an app without one is pushed from its existing output). Its id is `app`: `--only app` pushes only the apps, `--skip app` leaves them out, for a CI that builds elsewhere or has no dependencies installed (the push's build error says so). `lps diff` compares the `dist/` you have on disk with the site and never builds, so build first to compare the current source. An app listed with `intact: false` has a file on the site that is not the one of its build (edited on the server, or left by an interrupted push): `lps app push` puts the build back. `lps pull` leaves apps alone: pull them with `lps app pull`.
- **The entry must be an ES module, and its files must be in the build output.** `lps app push` fails with `No <script type="module"> entry found for app "<name>".` when the built HTML has no module script (a classic `<script src>` does not count), and with `Entry references files not in the build output: <files>` when the entry points at a file the build did not write. Check the build output in `dist/`, and the `entry` of `loopress.app.json` when there is no `dist/index.html`.
- **A failing build step stops the push.** The message is "`<command>` failed (exit code N)" followed by the last lines of the build output. When `node_modules` is missing, it adds a hint to run the install first. Nothing is uploaded. Inside `lps push`, the error also suggests `--skip app`.
- **A site that holds a build it never committed stops the snapshot.** Before replacing or removing a build, `lps app push` and `lps app rm` save it. When a file on the site has other bytes than its committed manifest says (an earlier push was interrupted before it committed), they stop with "\<path> on the site does not match the build it has committed". Run `lps app push` again to put a complete build on the site, then retry.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--dry-run`, `--json` and `--yes`, each where it applies. There is no `lps app diff`.

| Command | What it does |
|---------|--------------|
| `lps app pull [path]` | Pull every committed app into `apps/<name>/dist/`, see below. |
| `lps app push [name]` | Build and push the bundle for one app, or every app when `name` is omitted, see below. |
| `lps app list` | Print the apps currently on the site, with their build id, file count and total size. An app that was uploaded but never committed is flagged. `--json` outputs the raw array. |
| `lps app rm <name>` | Delete an app's bundle from `wp-content/loopress/apps/` and unregister its shortcode. Local files are left untouched. `--dry-run` / `-d` reports what would be deleted, `--yes` / `-y` skips the confirmation (and the extra one shown for a `production` environment), `--json` prints `{ name, deleted, status }`. Saves a snapshot, so `lps app rollback` puts it back: see [Rollback and Snapshots](/rollback/). |
| `lps app rollback` | Put back the builds the last push replaced, see below. |

### `lps app pull`

Pull every committed app into `apps/<name>/dist/`, writing a `loopress.app.json` alongside. An app whose `name` a local folder already declares goes into that folder, whatever the folder is called. When the app already has a `loopress.app.json`, its files go into its `assetsDir` and its local-only settings (`assetsDir`, `entry`) are kept: only `name`, `mountSelector`, `routing` and `crossOrigin` are refreshed from the site. When it has no `entry`, the site's is written if the build's `index.html` does not give the same one. The pull is refused when an `assetsDir` points into the folder of a local app the site does not have, since that folder may be removed, or when two apps would write different content into the same file.

```bash
lps app pull [path]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./apps` (or `loopress.json`'s `appDir`) | Local directory to write into |


Local app directories (a folder with a `loopress.app.json`) whose app the site held at your last pull from this machine and no longer has are removed on pull, so the directory mirrors what is on the site. An app the site never had is kept and listed as not on the site yet, and one with uncommitted changes in any of its files is kept too (`--overwrite` removes it), see [pull mirrors the site](/concepts/#pull-mirrors-the-site). In a terminal the list is shown and confirmed first; in scripts and CI they are removed with a warning.

The build folder (`assetsDir`) ends up with exactly the files of the site's build: a file of another build left in it is removed without asking, then listed. Three exceptions, where nothing is removed: an `assetsDir` that is the app folder itself, one outside it, and an app for which the site lists no file. An asset whose content already matches the site's is not downloaded again.

With `--json`, `app pull` prints `{ pulled, orphans, status }`.

Output of `lps app list`:

```
Apps (1):
  search
     Build:  9f2a1c7b4e10
     Files:  22 files, 2.44 MB
     Deployed: 2026-08-30T12:00:00+00:00
```

### `lps app push`

Build and push the bundle for one app, or every app in the directory when `name` is omitted. When two folders declare the same `name`, nothing is pushed: each would replace the build of the other. Name one folder to push only that one.

When the app directory has a `package.json` with a `build` script, the push runs it first (`<pm> run build` in the app directory), on a `--dry-run` too so the preview diffs a fresh `dist/`. The package manager comes from the `packageManager` field, else from the nearest lockfile up to the repository root (`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `package-lock.json`), else npm. A failing build fails that app with the end of the build output, and nothing is uploaded. Without a `build` script, `dist/` is pushed as is.

The push then builds a manifest of `dist/` (sha256 per file), asks the site which files it already has, uploads only the differences, then commits the new build in one step. The front end keeps serving the old build until that commit lands. When the site already runs this exact build (same files and settings), nothing is uploaded or committed: the grace files of the build before it stay in place.

```bash
lps app push [name]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `name` | every app in `appDir` | Push only this app, by its folder |

| Flag | Description |
|------|-------------|
| `--no-build` | Skip the `build` script and push `dist/` as is, for a CI that already built in an earlier step |

Pushing never removes another app on the site, but it removes the assets of builds older than the one generation it keeps (see "One generation of grace" above). A build that fails to upload or commit leaves the previous build serving.

Every real push also saves a [snapshot](/rollback/) for `lps app rollback`, with a copy of the bundles it sent and of the builds it replaced. Before uploading, the push reads the build it replaces from an earlier snapshot of this machine or, when none has it (a build pushed from CI or another machine), from the site: only the files the new build overwrites or drops are downloaded. When the site cannot give that build back, or when both builds take more than 25 MB, the push still succeeds and says so: a rollback that needs those files refuses before changing anything, undo the push by checking out the previous build in Git and pushing again.

With `--json`, `app push` prints `{ pushed: [{ name, buildId, uploaded }], status }`.

### `lps app rollback`

Put back the builds the last `lps app push` replaced: the CLI uploads the files of the previous build, then commits it, so a file the push changed or removed comes back and one it added leaves the build (it stays on disk for one more generation, like every replaced file on a push). See [Rollback](/rollback/) for `--list`, `--to` and `--dry-run`.

```bash
lps app rollback
```

The rollback uploads each app's previous build from the snapshot and commits it, and removes the apps the push created (`--dry-run` lists them). An app that existed before the push, or was created since by someone else, is never removed. When the snapshot has no full copy of a build to put back (see the size limit above), the rollback refuses, says why, and changes nothing.

## In wp-admin

The shortcode is front end: wp-admin has nothing to edit an app. The **Code** tab of the **Loopress** admin page lists every app on the site, read-only, with a copyable shortcode, see [WordPress plugin](/wordpress-plugin/).

## Related

- [Embed a React App in a WordPress Page With One Shortcode](/blog/embed-react-app-wordpress-shortcode/)
- [Typo-Tolerant Instant Search in WooCommerce with Algolia](/cookbook/search-and-data-services/instant-search-algolia-woocommerce-hooks/)
- [Which one to use](/which-one/)
