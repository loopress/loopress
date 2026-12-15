---
title: Hooks
description: Version-control WordPress actions, filters, and scheduled (cron) tasks as plain PHP files.
edition: full
---

A hook file is a plain PHP file in your project's `hooks/` directory. Pushed with `lps hook push`, each file's class binds one or more WordPress actions, filters, or cron jobs directly, the same primitive a `functions.php` snippet would use, just version-controlled and pushed like the rest of your project.

Unlike [REST routes](/routes/), a hook has no URL and no permission check of its own: once pushed, it runs automatically whenever WordPress fires the hook it's bound to, with no manage_options-style gate in front of it. For `#[Action]`/`#[Filter]` that means every request that fires that specific hook, from `init` (every page) to something narrower like `save_post` (only a save); for `#[Cron]` it means every occurrence of the schedule, in the background, not tied to any visitor at all. Keep that in mind when writing one, a mistake affects everything that hits the hook it's bound to, not just calls to one endpoint.

Not sure a hook is the right resource? See [Which one to use](/which-one/).

:::tip
Since these files call WordPress functions from a repo where WordPress isn't installed, set up [WordPress stubs](/editor-setup/) once to get autocomplete and static analysis in your editor. The same page covers the [`loopress/php-attributes`](/editor-setup/#loopress-attribute-classes) package, which resolves the `#[Action]`, `#[Filter]`, and `#[Cron]` attributes used below.
:::

<<<<<<< Updated upstream
## Quick example
=======
A hook file is a plain PHP file in your project's `hooks/` directory. Deployed with `lps hook push`, each file's class binds one or more WordPress actions, filters, or cron jobs directly, the same primitive a `functions.php` snippet would use, just version-controlled and pushed like the rest of your project.

Unlike [REST routes](/routes/), a hook has no URL and no permission check of its own: once pushed, it runs automatically whenever WordPress fires the hook it's bound to, with no manage_options-style gate in front of it. For `#[Action]`/`#[Filter]` that means every request that fires that specific hook, from `init` (every page) to something narrower like `save_post` (only a save); for `#[Cron]` it means every occurrence of the schedule, in the background, not tied to any visitor at all. Keep that in mind when writing one, a mistake affects everything that hits the hook it's bound to, not just calls to one endpoint.

## Anatomy of a hook file
>>>>>>> Stashed changes

```php
<?php

declare(strict_types=1);

use Loopress\Hooks\Attribute\Action;
use Loopress\Hooks\Attribute\Filter;

class ContentHooks
{
    #[Filter('the_content', priority: 20)]
    public function appendNotice(string $content): string
    {
        return $content . '<p>Thanks for reading!</p>';
    }

    #[Action('save_post')]
    public function onSave(int $postId): void
    {
        // ...
    }
}
```

Saved as `hooks/content-hooks.php` and pushed, `appendNotice()` filters `the_content` at priority 20, and `onSave()` runs on `save_post`.

Saved as `hooks/content-hooks.php` and pushed, `appendNotice()` filters `the_content` at priority 20, and `onSave()` runs on `save_post`:

```bash
# 1. Pull hook files from WordPress
lps hook pull

# 2. Edit locally, commit to Git
git add hooks/ && git commit -m "feat: append a reading notice via the_content"

# 3. Push to WordPress
lps hook push
```

## File format

### Anatomy of a hook file

Two things tie everything together:

| Element | Rule |
|---------|------|
| Class | Exactly one class per file, and nothing outside it but its namespace, `use` imports and attributes (a function outside the class is refused: make it a method, static if needed). The class name itself doesn't matter, discovered from the file's own tokens, not from its filename. Don't write an `ABSPATH` guard: the plugin adds one on push, and a guard you write yourself is rejected as code outside the class. |
| Method | Any public method attributed with `#[Action]`, `#[Filter]`, or `#[Cron]`. A file needs at least one, but a single class can carry as many as it wants, mixed freely. |

### `#[Action]` and `#[Filter]`

```php
#[Action(string $hook, int $priority = 10, int $acceptedArgs = 1)]
#[Filter(string $hook, int $priority = 10, int $acceptedArgs = 1)]
```

Both map straight onto WordPress's own [`add_action()`](https://developer.wordpress.org/reference/functions/add_action/) / [`add_filter()`](https://developer.wordpress.org/reference/functions/add_filter/): `hook` is the WordPress hook name, `priority` and `acceptedArgs` behave exactly as they do there.

A `#[Filter]` method must return the (possibly modified) value it receives:

```php
#[Filter('excerpt_length')]
public function shorten(int $length): int
{
    return 20;
}
```

### `#[Cron]`

```php
#[Cron(string $recurrence, ?string $hook = null)]
```

Runs a method on a recurring schedule instead of an existing WordPress event:

```php
use Loopress\Hooks\Attribute\Cron;

class InvoiceCleanup
{
    #[Cron('daily')]
    public function cleanup(): void
    {
        // ...
    }
}
```

`recurrence` is any WordPress schedule name: the built-in `hourly`, `twicedaily`, `daily` and `weekly` (`weekly` is core since WordPress 5.4, and the plugin needs 6.2), or a custom one your own code registers via the [`cron_schedules`](https://developer.wordpress.org/reference/hooks/cron_schedules/) filter.

By default the WordPress action bound to the job is `loopress_hooks_cron_{slug}_{method}` (slashes in a nested slug become underscores), pass `hook` to `#[Cron]` to name it yourself, useful if another part of your code needs to `do_action()` the same job on demand:

```php
#[Cron('daily', hook: 'acme_invoice_cleanup')]
public function cleanup(): void { /* ... */ }
```

## Behavior

### When a hook fails

If a hook method throws, it's caught and logged rather than left to break the page for every visitor: an `#[Action]` simply doesn't run, a `#[Filter]` falls back to the original, unfiltered value. The last error each file threw is also kept on the site and shown by [`lps hook list`](#lps-hook-list) and [`lps doctor`](/cli/doctor/), so a hook that keeps failing doesn't just look like it does nothing.

:::caution[Filters that restrict access fail open]
Falling back to the unfiltered value is right for `the_content`, wrong for a filter that denies something: if a `user_has_cap`, `rest_authentication_errors` or checkout validation filter throws, the original value goes through and your restriction is skipped: access is then only as limited as WordPress's own checks make it. The same goes for an `#[Action]` that guards access, such as a `template_redirect` that redirects anonymous visitors: caught, the page renders. A file that fails to load (a syntax error) isn't registered at all, with the same result.

Pass `onError: 'throw'` to `#[Filter]` or `#[Action]` for those hooks: the error is still recorded (`lps hook list`, `lps doctor`), then rethrown, so the request ends in an error and nothing is granted. The default is `onError: 'catch'`, the behavior described above.

```php
#[Filter('rest_authentication_errors', onError: 'throw')]
public function requireLogin(mixed $result): mixed
{
    return $this->check($result);
}
```

To return a specific restrictive value instead of failing the request, catch the error yourself:

```php
#[Filter('rest_authentication_errors')]
public function requireLogin(mixed $result): mixed
{
    try {
        return $this->check($result);
    } catch (\Throwable $e) {
        return new \WP_Error('rest_forbidden', 'Access denied.', ['status' => 401]);
    }
}
```

`#[Cron]` has no `onError`: a scheduled job grants nothing.
:::

#### Push warning

`lps hook push` (and `--dry-run`) warns, naming the file, the method and the hook, when an `#[Action]` or `#[Filter]` is on one of these hooks without `onError: 'throw'`: `user_has_cap`, `map_meta_cap`, `rest_authentication_errors`, `authenticate`, `determine_current_user`. It is only a warning, the push goes ahead. The warnings are also in the `--json` output (`warnings`) and in the MCP `hook_push` result.

### Cron scheduling

An unknown recurrence is not scheduled: it is only written to PHP's error log, and `lps hook list` does not show it. WP-Cron fires on site traffic, so a quiet site needs a system cron calling `wp-cron.php`.

The event is scheduled the first time the method is seen, and left alone after that: WordPress's own [`wp_next_scheduled()`](https://developer.wordpress.org/reference/functions/wp_next_scheduled/) check means it's only ever scheduled once. Changing `#[Cron('daily')]` to `#[Cron('hourly')]` later doesn't reschedule the already-running event, clear it yourself first with [`wp_clear_scheduled_hook()`](https://developer.wordpress.org/reference/functions/wp_clear_scheduled_hook/) if you need the new recurrence to take effect immediately.

Removing a `#[Cron]` method, or its whole file (`lps hook rm`, or a deploy that drops it), unschedules its event on the next request. A file that fails to load keeps its events until it's fixed or removed, so a typo doesn't reset a schedule. Uninstalling the plugin unschedules every event a hook file scheduled.

### What a push checks and keeps

Each file must start with `declare(strict_types=1);` exactly once, and declare exactly one class with no code outside it, same validation as `lps route push` (syntax check, class-name collision detection). On push the plugin adds an `ABSPATH` guard itself, right after the `declare` line, so a file is never reachable directly over HTTP: don't write one, it would be rejected as code outside the class. Pulls strip it again. Each file is also capped at 512 KB, and the whole `hooks/` directory at 8 MB total; a file over either limit is skipped at load time (logged, and shown in the admin tab) rather than risking memory exhaustion for the request. A push that would take the directory over the 8 MB total is refused with a 413 and nothing is written. Both limits are adjustable with the `loopress_max_file_bytes` and `loopress_max_files_total_bytes` filters.

Pushing mirrors the directory: a hook file on the server with no local counterpart is deleted in the same all-or-nothing request, and each one is listed (`Pruned: <name>`, also in `--dry-run` and `--json`). A file under a path the environment [excludes](/loopress-json/) is kept. The push refuses to prune, naming the path, when the local directory is missing or holds no `.php` file. On `production` it asks for confirmation first, and refuses in a non-interactive shell without `--yes`. [`lps hook rollback`](/rollback/) mirrors the push: it re-creates a pruned file and deletes a file the push added (listed first, `--yes` skips the prompt). Pass `--no-prune` to keep the extra files.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--json`, and `--yes` where it applies. All of them take the directory from the `path` argument, else `loopress.json`'s `hookDir`, else `./hooks`.

| Command | What it does |
|---------|--------------|
| `lps hook pull [path]` | Download all hook files from WordPress. A local `.php` file whose slug no longer exists on WordPress is removed, see [pull mirrors the site](/concepts/#pull-mirrors-the-site). `--dry-run` / `-d` shows what would be written. |
| `lps hook push [path]` | Upload `.php` files from a local directory, see below. |
| `lps hook list` | Print all hook files on WordPress, with load and runtime errors, see below. |
| `lps hook diff [path]` | What differs between your local hook files and an environment, or between two environments with `--against`. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only hook`). Exits `0` in sync, `1` on differences, `2` when the comparison failed. |
| `lps hook rm <filename>` | Delete one hook file from WordPress, by slug without `.php` (`content-filters` or `content/filters`). `lps hook remove` is an alias. Hook files live under `wp-content/`, outside the plugin directory, so deactivating the plugin does not remove them. `--yes` / `-y` skips the confirmation (required in a non-interactive shell), `--dry-run` / `-d` shows what would be removed. |
| `lps hook rollback` | Restore hook files to the snapshot saved before an earlier push. `--list` shows the snapshots, `--to <id>` picks an older one. See [Rollback and Snapshots](/rollback/). |

`lps hook rm` saves a snapshot too, so `lps hook rollback` puts the file back.

### `lps hook push`

```bash
lps hook push [path]
```

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be pushed without making any changes |
| `--no-prune` | Keep hook files on WordPress that have no local counterpart (by default push deletes them) |
| `--yes` / `-y` | Skip the confirmation prompt when pushing to `production` (required in a non-interactive shell) |

<<<<<<< Updated upstream
What the push checks and keeps is described under [Behavior](#what-a-push-checks-and-keeps).
=======
Each file must start with `declare(strict_types=1);` exactly once, and declare exactly one class with no code outside it, same validation as `lps route push` (syntax check, class-name collision detection). On push the plugin adds an `ABSPATH` guard itself, right after the `declare` line, so a file is never reachable directly over HTTP: don't write one, it would be rejected as code outside the class. Pulls strip it again. Each file is also capped at 512 KB, and the whole `hooks/` directory at 8 MB total; a file over either limit is skipped at load time (logged, and shown in the admin tab) rather than risking memory exhaustion for the request. A push that would take the directory over the 8 MB total is refused with a 413 and nothing is written. Both limits are adjustable with the `loopress_max_file_bytes` and `loopress_max_files_total_bytes` filters.

Pushing mirrors the directory: a hook file on the server with no local counterpart is deleted in the same all-or-nothing request, and each one is listed (`Pruned: <name>`, also in `--dry-run` and `--json`). A file under a path the environment [excludes](/loopress-json/) is kept. The push refuses to prune, naming the path, when the local directory is missing or holds no `.php` file. On `production` it asks for confirmation first, and refuses in a non-interactive shell without `--yes`. [`lps hook rollback`](/rollback/) re-creates a pruned file. Pass `--no-prune` to keep the extra files.

---
>>>>>>> Stashed changes

### `lps hook list`

Print all hook files currently on WordPress, with the reason a file failed to load, and the last error one of its methods threw while running:

```console
$ lps hook list
Found 2 hook files:

  content-hooks
  caps
    grant() threw while running as a filter, last at 2026-10-12T10:00:00+00:00: Undefined array key "role"
```

A runtime error is reported until the file changes: push a fixed version and it disappears. The same error is recorded at most once a minute, so a hook failing on every request doesn't write to the database on every request.

| Flag | Description |
|------|-------------|
| `--json` | Output raw JSON instead of formatted text |

## In wp-admin

The **Code** tab of the **Loopress** admin page lists every hook file currently on the site, read-only, with each cron's next run, the reason a file failed to load and the last error one of its methods threw. Hooks are managed from the repository: there is nothing to create, edit or remove in wp-admin. See [WordPress plugin](/wordpress-plugin/).

## Related

- [Which one to use](/which-one/)
- [Your WordPress Hooks Belong in Git, Not functions.php](/blog/wordpress-hooks-in-git/)
- [Typo-Tolerant Instant Search in WooCommerce with Algolia](/cookbook/search-and-data-services/instant-search-algolia-woocommerce-hooks/)
