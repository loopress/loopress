---
title: Options
description: Chosen wp_options rows in Git, as JSON files in options/ managed with lps option. Only the options you add are tracked.
edition: light
---

The `option` command group version-controls individual rows of the WordPress `wp_options` table: a plugin's settings array, the site's date format, the front page setting. Nothing is tracked by default. You pick the options you care about one by one with `lps option add`, and only those are ever pulled, pushed or compared.

## Quick example

```bash
# 1. Find the option you want (names only, never values)
lps option list --no-core

# 2. Start tracking it
lps option add wpseo_titles

# 3. Edit options/wpseo_titles.json, commit it, push it to another environment
lps option push --env staging
```

`lps option add` takes several names at once: `lps option add siteurl blogdescription`. Each name is checked and added on its own: a refused one (reserved, unreadable, missing) is reported and the others are still added, the command exits non-zero if any failed, and `--json` returns one entry per name (`{name, error}` for a failed one). With a single name (or duplicates collapsing to one), a refusal fails the command with its message instead, and `--json` prints the error object.

### Track a plugin's settings

`lps option list --plugin <slug>` keeps only the options whose guessed source is that plugin (the `SOURCE?` column, unconfirmed guesses ending in `?` included). Combined with `--json`, it feeds `add`:

```bash
lps option list --plugin woocommerce --json | jq -j '.[].name | select(test("^woocommerce_(bacs_accounts$|.*paypal|.*stripe|.*_[0-9]+_settings$)|^woocommerce-ppcp") | not) + "\u0000"' | xargs -0 -r lps option add
```

Read the list before adding it: nothing is tracked by default and the guess can be wrong. Leave out the options that hold state rather than settings: `*_db_version`, `*_version`, install timestamps, dismissed notices, caches. WordPress or the plugin rewrites them on its own, so the diff would never come clean. Delete their files from `options/` before committing (`lps option rm` would also delete the option on the site, unless you pass `--local-only`).

## File format

Each tracked option is one JSON file in `options/` (or `loopress.json`'s `optionDir`), named after the option:

```json
// options/wpseo_titles.json
{
  "autoload": "on",
  "name": "wpseo_titles",
  "readonly": false,
  "value": {"separator": "sc-dash", "title-home-wpseo": "%%sitename%%"}
}
```

An option value is copied as is between environments. Before pushing one to another site, check it doesn't embed post, page, term or user ids: those differ from one environment to the next.

## Behavior

- **Not shown in wp-admin.** The Loopress admin page does not list the tracked options.
- **Only tracked options are touched.** `lps option add` starts tracking one, pull and push never see the others. Push creates or updates, it never deletes an option you don't track.
- **A push is refused when the option changed in between.** Right before writing each option, it reads the option again and compares it with the value the push read when it started (the one saved for `lps option rollback`), and WordPress also refuses the write if the option changes between that read and the write. A settings page saved while the push runs is never overwritten silently: that option fails with "changed while this push ran", the others are written. `--overwrite` skips the comparison.
- **Every push and removal saves a snapshot**, so `lps option rollback` puts it back, see [Rollback and Snapshots](/rollback/). If a push prints a snapshot warning, no snapshot was saved and it cannot be rolled back, so check for one before relying on rollback. The snapshot keeps the [`refs`](#options-that-point-to-a-page) of each option, so a page reference is put back as the page's ID. A snapshot saved by an older CLI has none: the rollback then uses the ones in the option's file, so keep that file until the rollback is done.

### Theme settings

A theme's settings are in `theme_mods_<theme>`, where some values do not travel:

- **Additional CSS**: the CSS is a post, not an option. `theme_mods_*` only holds its id (`custom_css_post_id`), which `pull` leaves out of the file and `push` and `rollback` never write: each site keeps its own.
- **Image ids** (logo, header or background image) and **menu locations** (`nav_menu_locations`): copied as is, they point at whatever has that id on the target. Set menu locations with [`lps menu`](/menus/).

### Payment options

The command above leaves out the payment options, and both kinds of `woocommerce_<method>_<n>_settings` options: the number belongs to one site. Keep it that way:

- Gateway settings hold the provider's secrets. The plugin refuses the ones it recognizes (see below), which is not all of them.
- `woocommerce_bacs_accounts` holds bank account details.

The command still adds the settings of the other gateways, such as `woocommerce_bacs_settings` and `woocommerce_cod_settings`: review their files and delete them before committing.

An option that was already tracked and is now refused is left out by `pull`, `diff` and `push` with a message naming the field, the other options still work. Stop tracking it with `lps option rm <name> --local-only`. If Git already holds the key, replace it at the provider: deleting the file does not remove it from the history.

### Readonly options

Some options must not be copied from one environment to another, even when you want to watch them for drift: `siteurl` and `home` would repoint the target site to the source site's URLs. These are tracked with `"readonly": true` by default, and `option push` skips them:

`siteurl`, `home`, `db_version`, `initial_db_version`, `cron`, `rewrite_rules`, `WPLANG`, `default_role`, `users_can_register`, `uninstall_plugins`, `mailserver_url`, `mailserver_login`, `mailserver_pass`, `mailserver_port`

`readonly` is a local flag only. Set it to `false` in the file to push such an option anyway, or to `true` on any option you want to track without ever pushing it.

### SEO plugin settings

Site-wide SEO settings (title templates, robots and schema defaults) are one option row per plugin. Track the one for the SEO plugin you use:

```bash
lps option add rank-math-options-titles   # Rank Math
lps option add wpseo_titles               # Yoast SEO
```

Per-post SEO meta and redirects are content, edited in wp-admin, and are not versioned. Projects that used the former `lps seo` commands can delete their `seo/` folder (and any `seoDir` key in `loopress.json`) once the option above is tracked.

### Autoload

`autoload` accepts `on`/`yes`, `off`/`no` (the same thing, WordPress before 6.6 stores `yes` and `no`: `lps diff` reads them as equal), and `auto`, `auto-on`, `auto-off`. The three `auto` spellings are what `lps option add` writes when WordPress chose the autoload itself: on push they leave the decision to WordPress, which may reevaluate it when the value changes, and neither `lps diff` nor `lps pull` reads the site's own choice as a change: a pull keeps the `auto` of the file. Any other string is refused with a 422.

### Empty sidebars

In `sidebars_widgets`, an empty sidebar reads the same as a missing one: WordPress removes on its own the empty sidebars the theme does not register.

### Options that point to a page

Some plugins store a page's ID in their settings: Easy Digital Downloads keeps its checkout and confirmation pages in `edd_settings`, WooCommerce its shop page in `woocommerce_shop_page_id`. IDs differ between environments, so copying them would point at the wrong page, or at nothing.

Declare those values in the file with `refs`, mapping where the ID sits in the value to its post type:

```json
// options/edd_settings.json
{
  "name": "edd_settings",
  "autoload": "yes",
  "refs": {
    "purchase_page": "page",
    "success_page": "page"
  },
  "value": {
    "purchase_page": "checkout",
    "success_page": "checkout/purchase-confirmation"
  }
}
```

Then run `lps option pull`: the IDs in `value` are rewritten as page paths. From then on, `option push` turns each path back into the ID of that page on the target environment, and `lps diff` compares paths on both sides.

- A key is a dot path into the value (`checkout.success_page` for a nested setting), or `.` when the whole value is the ID (`woocommerce_shop_page_id`).
- An unset setting (`0`, an empty string, or a missing key) is left as is.
- A path must match exactly on the target: `home` never resolves to a child page `other/home`.
- The push fails for that option, with a message naming the setting, when the page doesn't exist on the target, or when the file still holds an ID instead of a path.
- On `option pull`, a reference to a page deleted on the site skips that option with a warning naming it: its local file is left as is, the other options are still pulled.
- Like `readonly`, `refs` is a local declaration: `option pull` keeps it.
- The core page pointers `page_on_front`, `page_for_posts` and `wp_page_for_privacy_policy` get `"refs": {".": "page"}` from `lps option add`, and `option pull` adds it to a file that has none.

Images are not covered: a reference to an image only resolves if that image already exists on the target environment. Loopress only copies content down, with [`lps content copy`](/workflow/#lps-content-copy), which also brings the site logo and icon.

### What the plugin refuses

The Loopress plugin enforces its own limits, whatever the local files say:

- **Options managed by another command**: `active_plugins`, `stylesheet` and `template` belong to [`lps plugin`](/plugins/) and [`lps theme`](/themes/).
- **Secret-looking names are not readable**: a name containing `secret`, `password`, `token`, `nonce`, `salt`, `credential`, or ending in `_key`/`_pass`, among others. This is a best-effort safeguard, not a guarantee: track only the options you need. To allow one specific name, add a filter on the site:

  ```php
  add_filter('loopress_option_readable', fn ($allowed, $name) => $name === 'my_plugin_public_key' ? true : $allowed, 10, 2);
  ```
- **Credential-looking values are not readable either**: an option whose value, or any string nested in an array or object, matches a well-known credential format is refused: the prefix-based rules of [gitleaks](https://github.com/gitleaks/gitleaks)' default config, about a hundred formats (Stripe, GitHub, GitLab, Slack, AWS, Google API, SendGrid, OpenAI, Anthropic, Shopify, PEM private keys, ...). The error names the format and the path inside the value, never the value. Same best-effort caveat: a credential with no recognisable format passes. The same filter allows it.
- **Credential fields are not readable**: an option holding a non-empty string in a field named `client_secret`, `webhook_secret`, `secret_key`, `private_key`, `api_password` or `api_signature`, at any depth, is refused too, prefixed (`test_webhook_secret`), hyphenated (`live-secret-key`) or with a mode suffix (`client_secret_sandbox`). The error names the field, never its value, and the same filter allows it. See [Payment options](#payment-options).
- **Options that change who can do what are not writable**: `default_role`, `users_can_register`, `siteurl`, `home`, `cron`, `uninstall_plugins`, `db_version`, `initial_db_version`, the `mailserver_*` options, and every `loopress_*` option. The `loopress_option_writable` filter re-allows a name the same way.
- **Values that aren't plain data**: an option holding a serialized PHP object can't be represented as JSON without losing information, so it's refused rather than corrupted.

Each refusal comes back with the plugin's own explanation.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--dry-run`, `--json` and `--yes`, each where it applies. Options are also part of the aggregate [`lps push`, `lps pull` and `lps diff`](/workflow/).

| Command | What it does |
|---------|--------------|
| `lps option pull` | Refresh every tracked option from WordPress. Options you haven't added are never pulled. A tracked option the site held at your last pull or push (or `option add`) from this machine and no longer has has its local file removed. One the site never had is kept and listed as not on the site yet. See [pull mirrors the site](/concepts/#pull-mirrors-the-site). |
| `lps option push` | Write every tracked, non-readonly option to WordPress. |
| `lps option list` | List option names and their autoload flag, never their values. |
| `lps option diff` | Show what differs for tracked options between your files and an environment, or between two environments with `--against`. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only option`). Exits `0` when clean, `1` on drift, `2` when the comparison failed. |
| `lps option rm <name>` | Stop tracking an option and delete it from WordPress. |
| `lps option rollback` | Restore tracked options on WordPress to the snapshot saved automatically before an earlier `lps option push`. See [Rollback and Snapshots](/rollback/). `--list` shows the snapshots, `--to <id>` picks an older one. |
| `lps option add <name>` | Read an option from WordPress and write its file, which starts tracking it. |

### `lps option push`

Write every tracked, non-readonly option to WordPress. Create or update only, it never deletes an option you don't track.

```bash
lps option push --env staging
```

`option push` compares each option's current value with the one it read when it started, right before writing it, and WordPress refuses the write if the option changed in between (someone saved the plugin's settings page meanwhile). Nothing is overwritten silently: pull, check, and push again.

### `lps option list`

List option names and their autoload flag, never their values. `CORE` marks a WordPress default option (certain), `SOURCE?` is a best-effort guess of the plugin that owns it.

`SOURCE?` is found in two steps. First, a name starting with an installed plugin's folder name, active or not, (`shop_settings` for `shop/`, the longest folder name winning) gets that plugin as a guess, with a `?`, as long as the plugin's code holds at least one option of that group (otherwise `easy_` from `easy-digital-downloads` would claim another plugin's `easy_fancybox_*`), and without the `?` when its code names that very option. Every other name is then searched in the installed plugins' code and in your own code under `wp-content/loopress/` (hooks, apps, libraries), shown as `wp-content/loopress`: written there as is, it shows the plugin without a `?` (confirmed). Built at run time, from a template such as `sprintf('shop_notice_%s', $id)` (a `%d` hole, or a variable named as an ID such as `$blog_id`, only fits a number) or `'shop_' . $id` (`_`, `-` or `.` before the run-time part), or holding, as its first or second word, a prefix like `shop` that at least three quarters of the attributed `shop_*` options belong to (an add-on such as `shop-recurring` may own the rest), it shows the plugin with a `?` (guessed). A name found in several plugins stays blank, unless only one of them is active: the active one wins.

```bash
lps option list
lps option list --no-core   # hide WordPress's own options
```

### `lps option rm`

Stop tracking an option and delete it from WordPress. Saves a snapshot, so `lps option rollback` puts it back: see [Rollback and Snapshots](/rollback/).

```bash
lps option rm <name>
lps option rm <name> --local-only   # only stop tracking it, keep it on WordPress
```

Option names that Windows reserves as device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9`, any case) cannot be tracked, since they cannot be a file name on Windows. `lps option add` and `lps validate` report them with a clear error.

## Related

- [Which one to use](/which-one/)
- [Rollback and Snapshots](/rollback/)
