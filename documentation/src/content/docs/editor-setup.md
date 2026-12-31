---
title: Editor Setup
description: Get WordPress autocomplete and static analysis in your project with WordPress stubs, without installing WordPress in your repo.
---

Your Loopress project holds plain PHP files, [REST route files](/routes/routes/) in `routes/` and [snippets](/snippets/) in `snippets/`, that call WordPress functions and classes: `get_option()`, `WP_REST_Request`, `sanitize_text_field()`. WordPress itself is not in the repo, so out of the box your editor flags all of them as undefined: no autocomplete, no signature help, and false errors on every line.

The fix is **WordPress stubs**: declaration-only versions of every WordPress function, class, and constant. They give your tooling the full WordPress API surface without installing or running WordPress. Pick the setup matching your editor below; they are independent, use one or combine them.

## VS Code with Intelephense

[Intelephense](https://marketplace.visualstudio.com/items?itemName=bmewburn.vscode-intelephense-client) ships WordPress stubs built in, they just aren't enabled by default. Add `"wordpress"` to the `intelephense.stubs` setting.

One gotcha: the setting **replaces** the default list instead of extending it, so you need the whole default list plus `"wordpress"`. Copy this into your project's `.vscode/settings.json`:

```json
{
  "intelephense.stubs": [
    "apache", "bcmath", "bz2", "calendar", "com_dotnet", "Core", "ctype", "curl",
    "date", "dba", "dom", "enchant", "exif", "FFI", "fileinfo", "filter", "fpm",
    "ftp", "gd", "gettext", "gmp", "hash", "iconv", "imap", "intl", "json",
    "ldap", "libxml", "mbstring", "meta", "mysqli", "oci8", "odbc", "openssl",
    "pcntl", "pcre", "PDO", "pdo_ibm", "pdo_mysql", "pdo_pgsql", "pdo_sqlite",
    "pgsql", "Phar", "posix", "pspell", "readline", "Reflection", "session",
    "shmop", "SimpleXML", "snmp", "soap", "sockets", "sodium", "SPL", "sqlite3",
    "standard", "superglobals", "sysvmsg", "sysvsem", "sysvshm", "tidy",
    "tokenizer", "xml", "xmlreader", "xmlrpc", "xmlwriter", "xsl", "Zend OPcache",
    "zip", "zlib",
    "wordpress"
  ]
}
```

Commit the file: everyone opening the project gets working WordPress completion with zero setup. This is the exact configuration the Loopress repositories themselves use.

## PhpStorm, or any editor via Composer

The [`php-stubs/wordpress-stubs`](https://github.com/php-stubs/wordpress-stubs) package provides the same declarations as a Composer dev dependency:

```bash
composer require --dev php-stubs/wordpress-stubs
```

PhpStorm indexes `vendor/` automatically, so WordPress symbols resolve as soon as the install finishes. The same goes for any editor whose PHP language server reads Composer's `vendor/` directory.

The stubs are declarations only, nothing in them executes, and as a dev dependency they never reach your production site.

:::note
If your project uses [Loopress's Composer resource](/composer/cli/), this is the same `composer.json`: keep your tooling in `require-dev`. `require-dev` also lands on a `local` site when you push, never on another environment, so your `routes/` files must not depend on it.
:::

## Static analysis with PHPStan

To go beyond autocomplete and actually type-check your REST route files, pair the stubs with [PHPStan](https://phpstan.org/) and the [`szepeviktor/phpstan-wordpress`](https://github.com/szepeviktor/phpstan-wordpress) extension, which teaches PHPStan WordPress-specific behavior on top of the raw declarations:

```bash
composer require --dev phpstan/phpstan szepeviktor/phpstan-wordpress php-stubs/wordpress-stubs
```

Then in `phpstan.neon`:

```yaml
includes:
    - vendor/szepeviktor/phpstan-wordpress/extension.neon

parameters:
    level: 6
    paths:
        - routes
    bootstrapFiles:
        - vendor/php-stubs/wordpress-stubs/wordpress-stubs.php
```

```bash
vendor/bin/phpstan analyse
```

This catches a wrong argument type or a misspelled WordPress function before `lps route push` does, and it runs fine in CI since it needs no WordPress installation. The Loopress plugin itself is checked this way at level 9.

## Loopress attribute classes

REST route files and hook files also reference a handful of Loopress attribute classes: `#[Permission]` in `routes/` files, `#[Action]`, `#[Filter]`, and `#[Cron]` in `hooks/` files. WordPress stubs don't cover these, so `use Loopress\Hooks\Attribute\Action;` stays flagged as undefined until you pull them in.

They ship as their own zero-dependency Composer package, `loopress/php-attributes`. It isn't on Packagist yet, so point Composer at the repository in your project's `composer.json`:

```json
{
  "repositories": [
    { "type": "vcs", "url": "https://github.com/loopress/loopress" }
  ],
  "require-dev": {
    "loopress/php-attributes": "dev-main"
  }
}
```

```bash
composer update loopress/php-attributes
```

The package holds only the attribute class declarations, nothing executes and, as a dev dependency, it never reaches your production site. Once installed they resolve through `vendor/autoload.php` like any other class, so PhpStorm and Intelephense index them automatically and PHPStan picks them up with no extra `bootstrapFiles` line.

Until the package is on Packagist, `lps composer push` to a `local` site cannot install it: the push sends your `require-dev` list but not your `repositories` entry, so the site has nowhere to find `loopress/php-attributes`. Remove its `require-dev` line before pushing to a local site, then add it back.

## Coding standard preset

**Coming soon:** `loopress/coding-standard` is not released yet. It ships with the Loopress plugin's January 2027 release and needs PHP 8.3. Until then, use the setup above: the commands below will work from that release on.

It is a ready-made PHPStan and PHPCS setup for the PHP of a Loopress project: route files (`routes/`), hook files (`hooks/`), snippets (`snippets/`) and block templates (`blocks/<slug>/render.php`).

- **PHPStan**, at level 8, reports mistakes such as a misspelled WordPress function, a wrong argument type or a post used without checking it exists, with no WordPress install. It includes the WordPress stubs, the `phpstan-wordpress` extension and the Loopress attribute classes, and knows that `$attributes`, `$content` and `$block` exist in `render.php`.
- **PHPCS** applies the `WordPress-Extra` rules on security, escaping, nonces, deprecated functions and correctness. The formatting and naming rules that clash with how Loopress files are written (spaces, short arrays, filenames, unprefixed globals, camelCase) are turned off.

At the release, you will install it with:

```bash
composer require --dev loopress/coding-standard
```

Then include it in `phpstan.neon`:

```yaml
includes:
    - vendor/loopress/coding-standard/phpstan.neon.dist
```

To use another level, or if you renamed a folder in `loopress.json`, set `parameters.level` or `parameters.paths` below the `includes:` line.

The preset only expects `$attributes`, `$content` and `$block` in `blocks/*/render.php`. If you renamed `blockDir`, to `widgets` for example, add the folder to `parameters.paths` and tell PHPStan about these variables too:

```yaml
parameters:
    paths:
        - widgets
    ignoreErrors:
        -
            identifier: variable.undefined
            message: '#\$(attributes|content|block)\b#'
            path: '*widgets/*/render.php'
```

Run both tools:

```bash
vendor/bin/phpstan analyse
vendor/bin/phpcs --standard=vendor/loopress/coding-standard/ruleset.xml $(ls -d routes hooks snippets blocks 2>/dev/null)
```

If you renamed a folder in `loopress.json`, replace its name in this command too: `parameters.paths` only applies to PHPStan. The `ls` keeps only the folders your project has. Only PHP files are read, a block's JavaScript and CSS are left alone.

For the security checks alone (escaping, nonces, SQL, capabilities), with no remark on layout, use `ruleset-security.xml` instead of `ruleset.xml`.

As a `require-dev` package, it also lands on a `local` site when you push, never on another environment. Do not add `dealerdirect/phpcodesniffer-composer-installer` or `phpstan/extension-installer`: they are Composer plugins, and a push to a local site refuses them.

## Stubs for other plugins

The `php-stubs` organization publishes stubs for major plugins too, useful when your REST route files or snippets call their functions:

| Package | Covers |
|---------|--------|
| [`php-stubs/acf-pro-stubs`](https://github.com/php-stubs/acf-pro-stubs) | ACF functions like `get_field()` |
| [`php-stubs/woocommerce-stubs`](https://github.com/php-stubs/woocommerce-stubs) | WooCommerce classes and functions |
| [`wpsyntex/polylang-stubs`](https://github.com/polylang/polylang-stubs) | Polylang functions like `pll_current_language()` |

Install the ones your site uses as dev dependencies, and list their files in `phpstan.neon`:

```yaml
parameters:
    scanFiles:
        - vendor/php-stubs/acf-pro-stubs/acf-pro-stubs.php
        - vendor/php-stubs/woocommerce-stubs/woocommerce-stubs.php
        - vendor/wpsyntex/polylang-stubs/polylang-stubs.php
```
