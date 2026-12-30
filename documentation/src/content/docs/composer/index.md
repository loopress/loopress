---
title: Composer
description: PHP libraries in Git as composer.json, installed on WordPress without SSH by lps composer or from wp-admin. Plugins and themes stay in loopress.json.
edition: full
---

`loopress.json` is what WordPress sees (plugins, themes, their active state). `composer.json` is what your PHP code needs (libraries). The `composer` command group and the **Dependencies** tab of wp-admin manage the second one.

Composer dependency management lets you manage PHP packages on your WordPress server without SSH access, from the CLI or from the WordPress admin.

## Quick example

```json
// composer.json
{
  "require": {
    "guzzlehttp/guzzle": "^7.9"
  }
}
```

```bash
lps composer push
```

Composer runs on the WordPress server and installs the library there.

## File format

`composer.json` is a standard Composer file holding the libraries only, in `require`. `require-dev` is sent to the `local` environment only. `lps composer init` creates the file, see [Composer CLI](/composer/cli/#lps-composer-init).

## Behavior

The server resolves `composer.json` itself and never installs from an uploaded `composer.lock`. A push lists the libraries it will remove and asks before removing any, see [Composer CLI](/composer/cli/#lps-composer-push).

### Other plugins' copies of a library

The libraries in your `composer.json` share PHP's class names with every other active plugin. If another plugin bundles a different major version of the same library without prefixing it, the first one loaded is used by both, which can break one of them. Loopress' own dependencies are prefixed and never take part in this. If it happens, align your constraint with the version that plugin bundles, or ask its author to prefix its dependencies.

Loopress tells you when it happens. After `lps composer push`, and in `lps doctor`, it checks which file serves the classes of each library of your `composer.json`. When it is another plugin's copy, both print a warning naming the plugin, its version and yours, for example:

```console
 ›   Warning: A library is served by another copy on this site:
  guzzlehttp/guzzle 7.9.2: GuzzleHttp\Client is served by plugin "Acme Forms" (6.5.8, wp-content/plugins/acme-forms/vendor/guzzlehttp/guzzle/src/Client.php), so your hooks and routes run that copy.
```

A warning only: the push succeeds and the doctor does not fail. The check reads what PHP would load in that request, without loading the library: an autoloader that is not Composer's is seen only through the classes it already loaded. The same warning shows in [Platform Diagnostics](/composer/diagnostics/) and in Site Health.

### Composer plugins

Composer runs on the server without plugins: no Composer plugin from your `composer.json` is ever executed there. Packages of type `wordpress-plugin`, `wordpress-theme` and `wordpress-muplugin` still go where `extra.installer-paths` says, Loopress places them itself. A push that requires any other Composer plugin is refused with a message naming the package. `composer/installers` is the one exception, since many WordPress.org plugins depend on it: it installs in `vendor/` and does nothing. You never need to require it yourself, and an old `composer/installers` entry in a site's `composer.json` is removed on the next push. A package of another type (a `wordpress-dropin`, another framework's) is installed in `vendor/`.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags). Details are in [Composer CLI](/composer/cli/).

| Command | What it does |
|---------|--------------|
| `lps composer pull` | Pull `composer.json`, and `composer.lock` when the server has one. |
| `lps composer push` | Upload `composer.json` and run Composer on the server. |
| `lps composer rollback` | Put back the `composer.json` of an earlier snapshot and run Composer on it. |
| `lps composer init` | Create a `composer.json` for your libraries. |

## In wp-admin

On a local or development site, you can search, install and remove packages from the Loopress admin page. Everywhere else they are read-only, see [Composer Admin UI](/composer/admin-ui/).

## Related

- [CLI](/composer/cli/): the `lps composer init/push/pull` commands
- [Admin UI](/composer/admin-ui/): search, install, remove and update packages from the WordPress admin
- [Security Audit](/composer/audit/): known CVEs and abandoned packages among your installed dependencies
- [Platform Diagnostics](/composer/diagnostics/): catches PHP version mismatches before they break an install
- [Using packages in code snippets](/composer/using-in-snippets/): load the Composer autoloader from a snippet
- [Composer Packages in a WordPress REST API Route](/blog/composer-packages-wordpress-rest-api-route/)
- [Installing Composer Packages in WordPress Without SSH](/blog/wordpress-composer-without-ssh/)
- [Why wordpress.org Won't Let You Install Composer Packages From a Plugin](/blog/wordpress-org-composer-rejection/)
- [Import a CSV into WordPress with a REST Route and League CSV](/cookbook/documents-and-files/csv-import-league-csv-wordpress-rest-api/)
- [Rendering a WordPress Post as a Downloadable PDF](/cookbook/documents-and-files/post-to-pdf-dompdf-wordpress-rest-api/)
- [Exporting WooCommerce Orders to XLSX with PhpSpreadsheet](/cookbook/documents-and-files/spreadsheet-export-phpspreadsheet-wordpress-rest-api/)
- [iCal Calendar Feed for WordPress Events with eluceo/ical](/cookbook/documents-and-files/ical-calendar-feed-eluceo-ical-wordpress-rest-api/)
- [Ticket QR Code Generation in a WordPress REST API Route](/cookbook/documents-and-files/qr-code-generation-wordpress-rest-api/)
