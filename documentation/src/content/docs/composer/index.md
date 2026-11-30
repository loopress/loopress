---
title: Composer
description: Sync composer.json and composer.lock between your local machine and WordPress without SSH, or manage dependencies straight from the admin.
edition: full
---

`loopress.json` is what WordPress sees (plugins, themes, their active state). `composer.json` is what your PHP code needs (libraries). This section covers the second one.

Composer dependency management lets you manage PHP packages on your WordPress server without SSH access, from the CLI or from the WordPress admin.

## Pages

- [CLI](/composer/cli/): the `lps composer init/push/pull` commands
- [Admin UI](/composer/admin-ui/): search, install, remove and update packages from the WordPress admin
- [Security Audit](/composer/audit/): known CVEs and abandoned packages among your installed dependencies
- [Platform Diagnostics](/composer/diagnostics/): catches PHP version mismatches before they break an install
- [Using packages in code snippets](/composer/using-in-snippets/): load the Composer autoloader from a snippet

## Related

- [Composer Packages in a WordPress REST API Route](/blog/composer-packages-wordpress-rest-api-route/)
- [Installing Composer Packages in WordPress Without SSH](/blog/wordpress-composer-without-ssh/)
- [Why wordpress.org Won't Let You Install Composer Packages From a Plugin](/blog/wordpress-org-composer-rejection/)
- [Import a CSV into WordPress with a REST Route and League CSV](/cookbook/documents-and-files/csv-import-league-csv-wordpress-rest-api/)
- [Rendering a WordPress Post as a Downloadable PDF](/cookbook/documents-and-files/post-to-pdf-dompdf-wordpress-rest-api/)
- [Exporting WooCommerce Orders to XLSX with PhpSpreadsheet](/cookbook/documents-and-files/spreadsheet-export-phpspreadsheet-wordpress-rest-api/)
- [iCal Calendar Feed for WordPress Events with eluceo/ical](/cookbook/documents-and-files/ical-calendar-feed-eluceo-ical-wordpress-rest-api/)
- [Ticket QR Code Generation in a WordPress REST API Route](/cookbook/documents-and-files/qr-code-generation-wordpress-rest-api/)
