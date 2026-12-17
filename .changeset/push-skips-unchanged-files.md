---
"@loopress/cli": minor
"@loopress/wordpress-plugin": patch
---

A push no longer rewrites the code the site already holds. `lps hook push` and `lps route push` leave out of their batch the files that match the site (`hooks: 3 unchanged`), `lps theme child push` writes nothing when every template, part and stylesheet matches, `lps app push` neither uploads nor commits a build the site already runs, and `lps composer push` does not run Composer when the site's `composer.json` and `composer.lock` match yours (`--force` still runs it). None of them saves a rollback snapshot when it wrote nothing, so `rollback` still undoes the last real change. On the plugin side, committing the build an app already runs no longer deletes the grace files of the build before it.
