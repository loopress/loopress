---
title: lps doctor
description: Self-diagnose connectivity, plugin, credential and hook problems for the targeted WordPress environment.
---

When a push or pull fails, `lps doctor` tells you whether the network, the plugin or the credentials are at fault.

```bash
lps doctor
lps doctor --env production
```

## What it checks

The command prints the targeted project, environment and URL (resolved like every other command, `--env` included), then runs the checks in order:

| Check | Failure means |
|-------|---------------|
| WordPress REST API reachable | The site is down, the URL is wrong, a security plugin blocks `/wp-json/`, or the site uses Plain permalinks (the doctor says which when it can tell). A 500 is a PHP fatal error: if the child theme causes it, run [`lps theme child rollback`](/themes/#behavior) |
| Loopress plugin installed | The `loopress/v1` endpoints are missing: the plugin is not installed, not active, or outdated |
| Credentials accepted | The application password is rejected by an authenticated core endpoint. On `application_passwords_disabled_for_user`, the doctor says so instead of blaming the credentials: enable Application Passwords for that user or use another account |
| Plugin recent enough for this CLI | `loopress/v1/capabilities` is missing: the plugin predates this CLI, update it. When it passes, the doctor also prints the edition, version, environment type, ACF, form and snippet integrations, active theme and Loopress child theme state |
| Parent theme installed | Shown only on failure: the active child theme's parent (named) is missing, so pages are blank. Install it again |
| No leftover temporary admin accounts | An interrupted Loopress Full install (see [`project config`](/concepts/#configuring-an-environment)) left its temporary administrator behind. Re-run `lps project config` to remove it, or delete it in wp-admin > Users. It never deletes. Skipped when the credentials are rejected, informational when they can't list users |
| Composer libraries served by their own copy | Loopress Full only, a warning that never fails the run: another plugin's copy of a library of your `composer.json` answers first, so hooks and routes run that version. Printed with `!`, naming the plugin and both versions, see [Other plugins' copies of a library](/composer/#other-plugins-copies-of-a-library). Printed as not checked when the plugin predates the check or its diagnostics fail |
| Hooks load and run without errors | A [hook file](/hooks/) failed to load, or one of its methods threw while running (the last error, until the file is pushed again). Skipped on Loopress Light, which has no hooks |

When a check gets a 403 whose body is not a WordPress JSON error (no `code`/`message`), the doctor says a firewall or security plugin (ModSecurity, Imunify360, Wordfence) probably blocked the request: allow-list the request or your IP in the firewall. A real WordPress 403 keeps the credentials message. Other commands print the same diagnosis.

A 401 that is a web page comes from HTTP authentication in front of WordPress (an `.htpasswd` on a staging site): it uses the same header as the Application Password, so exclude `/wp-json/` from it.

On a multisite network, the doctor says that it is [not supported](/wordpress-plugin/#multisite).

Each check prints ✓ or ✗ with the cause and the fix. If the site is unreachable or no credentials are stored, the other checks are skipped.

## Exit code

`lps doctor` exits non-zero when at least one check fails, so it can guard a CI deploy:

```bash
lps doctor --env staging && lps snippet push --env staging --yes
```

## Example output

```console
Project:      my-site
Environment:  production
URL:          https://example.com

✓ WordPress REST API reachable
✓ Loopress plugin installed (loopress/v1 endpoints)
✓ Credentials accepted (authenticated request)
✓ Plugin recent enough for this CLI (loopress/v1/capabilities)
- Plugin: Loopress Full 2026.17.1, environment type "production"
- Integrations: ACF active, forms none, snippets none
- Theme: twentytwentyfive (block theme)
- Loopress child theme: twentytwentyfive-loopress, not active, `lps theme activate`
✓ No leftover temporary admin accounts
✓ Hooks load and run without errors
✓ Composer libraries served by their own copy

All checks passed.
```

`lps doctor --json` returns the same information as a structured `{project, environment, url, checks, ok, pluginVersion, capabilities}` object instead, with one entry per check in `checks` and the site's capabilities as `capabilities` (absent when they couldn't be read).
