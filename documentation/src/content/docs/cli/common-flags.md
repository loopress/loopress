---
title: Common Flags, Dry Runs and CI
description: The flags every lps command shares, how dry runs report changes, how the CLI behaves without a terminal, and crash reporting.
---

This page is the reference for what every `lps` command shares. The rules behind them, projects, environments and how pull and push treat your files, are in [Concepts](/concepts/).

## Common flags

These flags work the same way on every command that accepts them. Resource pages only list the flags specific to a command.

| Flag | Description |
|------|-------------|
| `--env <name>` | Target this environment instead of the default one (`local`, or the project's only environment). Accepted by every command that talks to WordPress. |
| `--dry-run` / `-d` | Show what would happen without changing a site, see [dry runs](#dry-runs). |
| `--yes` / `-y` | Answer yes to confirmations: deleting local files on pull, pushing to an environment of type `production` (including the files `route push` and `hook push` delete there), `--prune`, removals, the deletions of a rollback. It never overrides the outside change check, `--overwrite` does. For an environment of type `production`, a non-interactive run also needs a [recognized CI provider](/ci/#production-needs-a-ci-provider): `--yes` alone in a plain shell is refused. |
| `--overwrite` | Push even over changes made on the site outside Loopress since your last push, see [changes made outside Loopress](/concepts/#changes-made-outside-loopress). Not implied by `--yes`. |
| `--json` | Print a structured result instead of formatted text, for scripts and the [MCP server](/cli/mcp/). |

### Warnings in the JSON output

With `--json`, the warnings a command prints in the terminal are in a `warnings` array, next to the fields of the result or next to `error`. It also holds the reason each item failed, which `error` only counts. The key is left out when there is nothing to warn about.

```json
{
  "error": { "message": "1 post type failed to push.", "name": "Error" },
  "warnings": ["Failed to push event: Request failed (422) on https://staging.example.com/wp-json/loopress/v1/post-types: ..."]
}
```

- `lps push`, `lps pull`, `lps theme push` and `lps theme pull` put the name of the step first: `post types: Failed to push event: ...`.
- A command whose result is a list (such as `lps option pull` or `lps page list`) keeps printing that list alone on stdout. Its warnings go to stderr, one `Warning: ...` line each.
- `lps validate` keeps its own `warnings`, a list of `{file, message}`.

## Dry runs

Most commands accept `--dry-run` (`-d`), which shows what would happen without changing a site. `lps app push --dry-run` still runs the app's build script and can change its local build output (`dist/`): add `--no-build` to preview without building. `lps push --dry-run` says "nothing to push" for each step the site already holds, and ends by naming the steps that would write. A step that cannot compare its files, like Composer, counts as one that would push.

```bash
lps snippet push --dry-run
lps composer push --dry-run
```

A push's dry run still reads the target site, the same way [`lps diff`](/workflow/#lps-diff) does, so it fails when the real push would be refused: for example `lps acf push --dry-run` on a site where ACF isn't active.

It also says, for each local item, what the push would do to the site's copy: `created` (the site doesn't have it), `changed` or `unchanged`. A file whose local and site copies match shows as `unchanged`, so you can see at a glance what the push will really change:

```text
$ lps hook push --dry-run
[dry-run] unchanged: bakery-info
[dry-run] changed: products
```

With `--json`, the same list is the result's `changes` array (`{"id": "products", "status": "changed"}`), next to the fields the result already had. A `changed` item also has `site`, a fingerprint of the value the site holds now: it changes when the site does. The dry runs of the child theme, Composer, plugin and theme version pushes have no `site`. A few pushes say more:

- `lps acf push`: ids are `<type>/<key>` (`field-groups/group_product_details`), and a changed field group names its top-level fields under `fields` (`added`, `changed`, `removed`).
- `lps theme child push`: `changes` is split into `templates`, `parts` and `css`. `css` has `style.css`, the bundle of `theme/css/`, and one entry per `theme/blocks/` file. The child theme mirrors the project, so a file it has and the project doesn't is `removed`. A CSS file is `unknown` when the site's Loopress plugin is too old to report its CSS. `outsideChanges` lists the files changed on the server that the push would undo (`{"path": "functions.php", "status": "added"}`), when there are some.
- `lps app push`: `files` is the number of files the push would upload.
- `lps push` and `lps theme push`: each step under `results` carries that step's own result in `result`.

`lps plugin push` and `lps theme version push` don't need them: their dry run already lists what it would install, update or remove. `lps composer push` doesn't list per-item statuses yet.

The statuses use the same comparison as `lps diff`, so a value WordPress stores in another form than your file (a default ACF fills in, a Global Styles value WordPress rewrites) makes the item `changed` even when the push wouldn't change what the site does.

## CI and non-interactive use

Without a TTY, or when the `CI` environment variable is set, the CLI never hangs waiting for a prompt:

- Confirmations take their default answer and log it. Pass `--yes` (`-y`) to answer yes explicitly.
- Commands that require interactive input (`lps init`, `lps project config`) fail immediately with instructions. Configure projects on your machine and commit `loopress.json`; in CI, target environments with `--env`.
- Pushing to an environment of type `production` (whatever its name) asks for confirmation in a terminal, and requires `--yes` in CI:

```bash
lps snippet push --env production --yes
```

- A push that would overwrite changes made on the site outside Loopress fails and names them. Pass `--overwrite` to push anyway, see [changes made outside Loopress](/concepts/#changes-made-outside-loopress).
- Pull commands that would delete local files no longer present on WordPress remove them and report them, see [pull mirrors the site](/concepts/#pull-mirrors-the-site).

See [CI/CD Integration](/ci/) for complete pipelines.

In a terminal, pressing Ctrl+C at a prompt cancels the command: it prints `Aborted.`, writes nothing more, and exits with code 130, so a script can tell a cancel from a failure (exit 2). A cancel is not sent as a crash report.

## Error reporting

Crash reporting is opt-in: nothing is sent until you say yes. The first time you run a command in an interactive terminal, the CLI asks once (the default is no) and remembers your answer. In a non-interactive shell or in CI it never asks, and sends nothing until you have opted in.

If you say yes, a crash report to Sentry includes the command name, the names of its flags (never their values or the arguments you typed), your Node.js version, and OS, and the error message with site URLs removed. WordPress credentials are never included.

```bash
lps telemetry enable    # Opt in
lps telemetry disable   # Opt out, persists across all future commands
```

Set `LOOPRESS_TELEMETRY_DISABLED=1` to override a persisted yes for a single run, useful in CI.

## Update check

Once a day, the CLI asks the npm registry (`registry.npmjs.org`, or the registry your npm configuration sets) for the latest `@loopress/cli` version, from a background process, and prints a notice on a later run when a newer one exists. The request names only the package, plus the auth token your npm configuration holds for that registry, or its legacy `_auth` value, when there is one. Nothing goes to Loopress, and it does not depend on the crash reporting answer. Set `LPS_SKIP_NEW_VERSION_CHECK=true` to turn it off, in CI for example, and leave `LPS_FORCE_VERSION_CACHE_UPDATE` unset: it makes the check run anyway.

## Related

- [Concepts](/concepts/)
- [CI/CD Integration](/ci/)
