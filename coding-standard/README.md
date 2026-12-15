# loopress/coding-standard

PHPStan and PHPCS preset for the PHP of a Loopress project: route files (`routes/`), hook files (`hooks/`), snippets (`snippets/`) and block templates (`blocks/<slug>/render.php`).

It needs no Composer plugin: the site's Composer refuses every plugin but `composer/installers`, and a `require-dev` package also lands on a `local` site when you run `lps composer push`.

## What it checks

**PHPStan** (`phpstan.neon.dist`), level 6:

- the [`phpstan-wordpress`](https://github.com/szepeviktor/phpstan-wordpress) extension and the WordPress stubs, so a misspelled WordPress function or a wrong argument type is reported without a WordPress install;
- the Loopress attribute classes (`#[Permission]`, `#[Action]`, ...), through `loopress/php-attributes`;
- the folders `routes`, `hooks`, `snippets` and `blocks`, those that exist in the project;
- `$attributes`, `$content` and `$block` in `blocks/*/render.php` are not reported as undefined: WordPress puts them in scope.

**PHPCS** (`ruleset.xml`, the `Loopress` standard): `WordPress-Extra` (security, escaping, nonces, deprecated functions, correctness), without what clashes with how Loopress files are written:

- tabs, spaces inside parentheses and long arrays (the docs write PSR-12 style);
- `class-*.php` file names, since route and hook files are named after their resource;
- plugin prefixes for globals: a route or hook class has no namespace, and a snippet runs in the global scope;
- camelCase methods and variables.

Each exclusion is commented in `ruleset.xml` with the file shape that needs it.

## Install

`loopress/php-attributes` is not on Packagist yet, so point Composer at the repository (see the [editor setup](https://docs.loopress.dev/editor-setup/) page):

```bash
composer require --dev loopress/coding-standard
```

PHPStan, in your `phpstan.neon`:

```yaml
includes:
    - vendor/loopress/coding-standard/phpstan.neon.dist
```

```bash
vendor/bin/phpstan analyse
```

If you renamed a folder in `loopress.json`, or want a higher level, set your own `parameters.paths` and `parameters.level` after the `includes:` line.

PHPCS:

```bash
vendor/bin/phpcs --standard=vendor/loopress/coding-standard/ruleset.xml $(ls -d routes hooks snippets blocks 2>/dev/null)
```

The `ls` keeps only the folders your project has: PHPCS stops on a path that does not exist.

Do not add `dealerdirect/phpcodesniffer-composer-installer` or `phpstan/extension-installer` to the project: they are Composer plugins, and `lps composer push` to a local site refuses them. This package declares `replace` on the first one, which `phpcsstandards/phpcsutils` requires.

## Tests

```bash
composer install
composer test
```

`tests/fixtures/valid` is a project with one file per resource kind that holds PHP, which must pass both tools. `tests/fixtures/invalid` holds a known error each tool must report. `tests/run.php` runs both from a copy of each fixture, where the preset sits in `vendor/loopress/coding-standard` as it does in a project.
