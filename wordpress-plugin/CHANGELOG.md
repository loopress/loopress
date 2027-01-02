# @loopress/wordpress-plugin

## 2027.0.1

### Patch Changes

- 0bed42a: Reading a child theme that holds a template or part the server cannot read no longer raises PHP warnings.
- c640805: Pushing the `home` page again no longer rewrites it when nothing changed, so its modified date stays the same. The front-page setting is still restored.

## 2027.0.0

### Major Changes

- 9705388: The plugin now requires PHP 8.3 or later. From October 2027, a site on PHP 8.3 sees the next minimum (PHP 8.4, from January 2028) announced on the plugin's admin page.

### Minor Changes

- f247dad: A block's `view.js` can import WordPress script modules such as `@wordpress/interactivity`: the plugin declares them to WordPress. Until now the import only worked on a page where something else, often the theme's menu, loaded the same module.
- dac5c36: The child theme now records a hash of every file a push writes, reports the files changed on the server since, and refuses a push when one changes while it runs. When the previous version of the child theme cannot be deleted (files owned by another user), the push succeeds with a warning instead of an error 500, and the next push removes what was left. On a multisite network, only a super admin can now save or read the snapshots of code and themes, and those saved before this version cannot be restored from the site.
- 8188f15: The logs can now be read from the terminal with `lps logs`: the plugin sends the site's clock with the lines.
  
  `lps route push` is now recorded on the site: the Overview tab lists it, and `lps logs --since push` counts from it.
- 9e9e220: The Performance tab now sums up the whole profile logs rather than their last 512 KB, and the same sums can be read from the terminal with `lps performance`.
- f386616: Pushing a changed menu keeps the id of the items still in the file, and the data other plugins attached to them (an icon, a mega menu). Before, every item was created again and that data was lost. An item is recognized by what it links to, its fields and its place. It is created again, without that data, when its link changes, or when it could be one of several identical items. Items with the same link that are renamed and reordered in one edit can be matched by their place, and swap their data.
- 148e637: A page taken over by `lps page push --overwrite` can be given back as it was by `lps page rollback`, editable in wp-admin again. A page push is refused when the page changed on the site since the CLI read it.
- 6c13610: The profile log says what failed and where: each line lists the errors of its request with their type, file and line in your repository (`TypeError, api/catalog.php:42`), never their message. A request where a hook or a block threw is now logged even when the page answers 200, at most once a minute per file. The **Performance** tab sums them up in a new **Errors** table.
- 242789a: The logs no longer leave the site as written: known secrets (the site's own database password, keys and site token, tokens in a known format, passwords), emails and IP addresses are replaced by a placeholder such as `[redacted: email]`, in the **Logs** tab and in the `loopress/v1/logs` endpoint. Other personal data can remain. The log files on the server are unchanged.
- 632e33e: Times the routes, hooks, blocks and boot Loopress runs: a `Server-Timing` header on REST responses for administrators, and in Loopress Full, one line per slow (500 ms or more), failed or sampled request in files under `wp-content/loopress/logs/`, about 20 MB at most. **This is on by default, on updated sites too.** The files stay on your server, nothing is sent. Raise the threshold, change the share of requests sampled, or turn it all off under **Settings → Request profiling**, or with `define('LOOPRESS_PROFILE', false)` in `wp-config.php`. A new **Performance** tab sums them up, ranks endpoints by their share of the SQL queries, lists the SQL queries repeated within a request and the outgoing HTTP calls per host. Its **Debug mode** times each SQL query for 15 minutes. A new **Logs** tab shows the end of the PHP log and of the profile logs.
- 83d1bd3: The routes `lps theme child rollback` uses can run without loading the child theme, so a PHP fatal error in its `functions.php` no longer blocks the rollback. The plugin also tells `lps doctor` when the parent of the active child theme is not installed.
- 8c51084: A site connected to the console now sends its errors every hour while profiling is on: type, file, line, the code that was running, how many times and when. Error messages and log lines are never sent. Already connected sites start by themselves, and Settings, Console says when profiling is off or why the console refused a report.
- 51e6445: A site connected to the console now sends its performance data every hour with its errors, while profiling is on: requests, durations and SQL queries per registered REST route or ajax action, and the time of your routes, hooks and blocks on slow and failed requests. Requested URLs and paths, SQL and log lines are never sent. The hours the logs still hold are sent again after the update.

### Patch Changes

- 0036f46: Error messages and Composer output in wp-admin no longer show HTML entities such as `&quot;`.
- 15deb15: Two apps deployed or removed at the same moment no longer lose one of the two builds: the commits take turns.
- 274971c: When a page asks for a template that only the inactive Loopress child theme has, the message names the command that activates it: `lps theme activate`. It named one that does not exist.
- 51b7c33: The child theme's `style.css` now loads after the parent theme's CSS, on the site and in the editor, so your rules win over the parent's at equal specificity. It used to load before, and Twenty Twenty-Five's own stylesheet won. A project that relied on the old order can look different after this update.
- 0036f46: The Dependencies tab always shows the security advisories and the available updates. The two checks run at the same time, and one was refused because the other was running, without a word: they now wait for each other.
- 64e5358: A hook or REST route file whose own code holds the text of the `ABSPATH` guard (in a string or a heredoc) now comes back from `lps hook pull` and `lps route pull` byte for byte. Before, every copy of that text was removed from the pulled file, which then no longer parsed.
- 20685f9: A Composer package whose `extra.installer-name` is not a single folder name (a slash, a backslash, a NUL byte, `.` or `..`) now fails the Composer run with a message naming the package, instead of installing outside the plugins folder.
  
  A package already installed with a nested `installer-name` such as `a/b` keeps working: Composer can still update or remove it, as long as the name stays inside the plugins folder. A name that escapes it is refused.
- 0036f46: A menu is found by its slug only. Pushing or removing the menu `footer` could overwrite or delete another menu named "Footer" with a different slug, because WordPress also looks menus up by name and by ID.
- 0036f46: A menu name holding an `&` no longer shows as changed after each push, and backslashes in menu names, item titles and descriptions are kept. A file pulled before this holds `&amp;` in the name: pull it again.
- a75fc38: A menu item whose page is in the trash stays in the pulled menu file, with a warning, and keeps the items under it. It was dropped without a word, and the next push moved its children to the top level.
- 9aa31a3: A template, template part, block style, theme asset or page name that ends with a line break is refused instead of being written.
- 7d3ce64: The Dependencies tab no longer warns that a package requires a PHP version when the package states none.
- 8fa0ec6: The options route leaves the Additional CSS post id (`custom_css_post_id`) out of the `theme_mods_*` it returns, and a write keeps the site's own value. An id copied from another site could point to a page, which WordPress then printed as CSS and overwrote on the next save of Additional CSS.
- 084d306: `lps option list` no longer runs out of memory on a site with a large request profiling log: the search for the plugin behind each option skips the files Loopress generates.
- a75fc38: The pages route reports a `post_content` written on a managed page outside Loopress, so the CLI can show it and stop before a push blanks it, and a page rollback puts it back.
- dfb2214: An option holding a filled credential field (`client_secret`, `webhook_secret`, `secret_key`, `private_key`, `api_password`, `api_signature`, prefixed or not), such as PayPal or Stripe gateway settings, is now refused, so it no longer reaches your files. `option pull`, `diff` and `push` name it and go on with the other options. If Git already holds such a key, replace it at the provider.
- 7301bb7: On a host that keeps `wp-content/` read-only, reading the Composer dependencies no longer fails with a server error. Uninstalling the plugin also removes its hourly scheduled event.
- bf995fa: Renaming a hook or REST route file without renaming its class no longer fails the push with "Class ... is already declared by WordPress core or another plugin": the push prunes the old file and writes the new one in the same request.
- 0133415: The plugin now records that the last push left no rollback snapshot, because it was over 1 MiB or its upload failed, so the CLI does not take an earlier snapshot for it.
- b233677: The token pasted under Settings, Console in Loopress Full is now called **site token** instead of "environment token". Only the wording changes: a connected site stays connected.
- 0036f46: When Code Snippets fails to save an update, the push now reports the error. Before, it was read as a snippet missing on the site, and the push created a second copy.
- 1c9a8db: The site tells the CLI which snippet plugin it uses, and why Code Snippets refused to activate a snippet, so that `lps snippet push` can place CSS where that plugin takes it and report the reason.
- ec37cb4: A pushed file refused for invalid PHP now names the right line, the one in your repo: the line was off by the lines Loopress adds to the deployed file. The reason is no longer empty on a server that displays PHP errors.
- d81a784: Loopress screens in wp-admin: a list that cannot be read shows an error instead of "nothing pushed yet", the Performance and Logs tabs work with plain permalinks, a Composer package can be changed while the Dependencies tab checks for updates, Settings says when a setting could not be loaded or saved, the badge follows the answers given there, Back shows the right tab, an expired page asks to be reloaded, and code and tables read correctly in right-to-left languages.
- 0036f46: Snippets pushed to WPCode keep their backslashes. Every backslash was removed from the code (`\d+` in a regex, `App\Models\User`), on a create and on an update. Push your WPCode snippets again to repair them. Tags holding an `&` are also read back as typed.

## 2026.25.0

### Minor Changes

- c07514d: Prepares the move to PHP 8.3. A site still on PHP 8.2 now sees a warning on the Loopress admin page: from its first release of January 2027, the plugin needs PHP 8.3 or newer, since PHP 8.2 gets no security fixes after December 31, 2026. Nothing changes on such a site until then. From that release on, it keeps the version installed and stops receiving updates until it moves to PHP 8.3: Loopress Full now tells WordPress the minimum PHP of each release, so WordPress does not offer or auto-install a release the server cannot run, Loopress Full refuses to download one whatever starts the update, its admin page asks for a PHP upgrade instead of offering it, and a release whose minimum cannot be read is not offered. `loopress.php` declares `Requires PHP`, and below that version the plugin stays inactive with an admin notice instead of a fatal error.
- 1762c7b: Admin UI polish: the "Loopress only" switch sits at the right of the section title with the description below at full width, the tab menu keeps its size when a tab is selected and has some padding, and security advisories are grouped in one block by package.
   A badge in the admin bar and the sidebar menu counts what needs a look (a PHP version below the next minimum, a resource changed outside the CLI, pushed files that failed to load, skipped declarations, Composer and apps diagnostics, security advisories and abandoned packages, and the consent questions), coloured by the most serious kind, with the detail by kind in the admin bar dropdown. The security audit is cached for 15 minutes. Errors and drifts in the dropdown show the CLI command that fixes them from the repo (`lps hook push`, `lps route push`, `lps composer push`, `lps diff`), one click copies it.
- 16c5b8e: The push log (`loopress/v1/pushes`) reports whether a resource changed outside Loopress as `changedOutside`. The old `drift` field is still sent for this release and will be removed in the next one. The push log labels "Post types" and "Theme styles" become "Custom post types" and "Global Styles".

### Patch Changes

- 74acaf9: The notice on a screen whose settings were pushed no longer says changes are overwritten by the next push, which was not true. It now says the developer deploys those settings from the site's code, and that a change made there is shown to them at their next deployment, which stops until they decide to keep it or replace it (an item deleted there is recreated by the next deployment).
- f82e5d6: A site that runs Loopress from a source checkout (a dev site linked to the repo) is no longer offered plugin updates, and refuses a Loopress release if one is installed anyway. WordPress deletes the old plugin folder after an update, and that delete follows the link: it wiped the checkout, uncommitted work included.
- 975b439: `lps option list` guesses more option sources: it scans every installed plugin, active or not (an active one wins a name both hold), and the site's own code under `wp-content/loopress/` (shown as `wp-content/loopress`), reads names a plugin builds with a dot (LiteSpeed Cache's `'litespeed.' . $name`), learns a prefix held by three quarters of its options even when add-ons share it (EDD's `wpdb_edd_*` tables), and picks the longest matching plugin folder name. A plugin's folder name now counts only when its code holds an option of that group, a `%d` placeholder or an ID variable only fits a number, a few more WordPress core options are recognized, and options whose prefix several plugins merely mention (a deleted plugin's) are left blank instead of attributed to one of them.
- 38b4b24: Internal layout of the plugin's PHP code: a feature keeps its files at its root unless several of one kind share a folder, the code both editions use moves to `src/Shared/`, and the guessing of which plugin owns an option moves out of `OptionsService` into its own class. No behavior change.
- caddd74: Internal cleanup, no behavior change: every module now gets its dependencies from the plugin's container, every feature (Light included) is plugged in through its own `Feature.php`, and code comments no longer refer to past issue numbers.
- af3d4dc: The admin screens use the Loopress vocabulary: "Unchanged" instead of "In sync" and "Changed outside Loopress" on the Overview, "pushed" instead of "deployed" for apps, "coded pages", "environment token" on the Settings tab, and no more "sync" in the plugin description.
- b627ca0: The namespace help text and the conflict error name `route.namespace` and the `routes/` folder, not `api.namespace` and `api/`.

## 2026.24.0

### Minor Changes

- 99b12f0: Loopress no longer writes `config.platform.php` into the site's `composer.json`: a new file has no pin, an existing pin is kept, and the "Set to PHP" button and its `POST /composer/fix-platform` route are gone. Two environments on different PHP patch versions can now hold the same `composer.json`. Diagnostics only flag a pin higher than the server's PHP; a lower pin is yours to choose.
- dac4fd8: A built-in role can be granted extra capabilities from `roles/<role>.json` with `{"grant": [...]}`. They are added in memory on every request and never saved to the roles option, even when another plugin saves the roles. Replacing a built-in role is still refused.
- c70130b: `#[Filter]` and `#[Action]` take an `onError: 'throw'` argument for hooks that restrict something (`user_has_cap`, `rest_authentication_errors`, a guarding `template_redirect`): an error is still recorded, then rethrown, so the request fails instead of skipping the restriction. The default, `onError: 'catch'`, is unchanged. A push also warns, naming the file, method and hook, about a callback on a known security hook declared without it.
- 7ab47b4: `lps option list` finds the plugin behind more options, about 5 times faster: it now also attributes names a plugin builds at run time (a `sprintf()` template, a concatenated prefix, or a prefix its other options share) as guesses, and reads each plugin file once instead of once per option name.
- 32b11d6: New `lps page rm <slug>` (and the `page_rm` MCP tool): shows the page's title and URL, warns when the front page, the posts page or a menu item points at it, saves a snapshot, moves the page to the WordPress trash (never a permanent delete, so its ID, menu items and SEO data come back) and deletes the local file once the site has trashed it. `lps page rollback` takes a removed page out of the trash and rewrites it from the snapshot.
- 9115e84: The Loopress Full admin page is translatable: the Code, Dependencies and Settings tabs, the update check and the warning banners now go through WordPress's translation functions, under the `loopress-full` text domain. Loopress Full ships no translation yet, so it still reads in English until one is added.
- a86b2f9: The Loopress admin page, the "Managed by Loopress" notice, the admin bar details and the Site Health checks are translatable. Each edition's zip now uses its own text domain everywhere (`loopress-light` or `loopress-full`), in PHP and in the admin page script, and loads the script's translations, so a language pack from translate.wordpress.org applies to Loopress Light.
- b9e7272: Breaking: `api.namespace` refuses WordPress core's namespaces (`wp/*`, `oembed/*`, `wp-site-health/*`) and one another plugin registered on the site, so your routes can no longer replace their endpoints. A site that already uses `wp/...` or `wp-site-health/...` serves its routes under the default `loopress-api/v1` after the upgrade: before upgrading, choose another namespace in `loopress.json`, update the consumers of those routes, and push.

### Patch Changes

- 78f3c2a: `lps acf push` keeps backslashes: a field's instructions or a validation pattern such as `^\d+$`, and an ACF post type or options page description, lost a level of backslashes on every push, and `lps acf diff` hid it. Values a previous push already damaged cannot be read back from the site: `lps acf diff` now shows them as drift where your files still hold the right value, and the next push repairs them. `lps acf pull` also exports clone fields as stored (ACF Pro, SCF): a seamless clone was pulled as copies of the fields it clones, so the push of that pull deleted the clone, and a `group` clone gained copies of their sub fields.
- 6782600: `lps diff` now comes clean for a hand-written ACF repeater: the `parent_repeater` key ACF stores on a repeater's sub fields is part of what the plugin expects a pushed field group to read back as.
- f5dc680: The admin page script is about 35 KB lighter in Full: the package search form no longer bundles a form library.
- 5ec8a77: `lps composer push` lists the libraries it will remove from the site, in a dry run too, and asks for confirmation (or `--yes`) before removing any. A `composer.json` with no `require` key while the site has libraries is refused, so a misspelled `require` no longer wipes them all. On a local environment, `require-dev` is now kept as `require-dev` on the site instead of being merged into `require`, so a pull no longer moves it.
  
  `lps push` no longer answers yes for its steps: confirming production once still covers every step, but a step that uninstalls plugins or libraries, or prunes files, asks first unless you pass `--yes`. The admin's package list shows `require-dev` packages again, marked `dev`. A plugin from before this release keeps installing `require-dev` under `require` as it did, instead of removing it.
- b261bfd: `lps plugin push --force` takes over Elementor on the first run when the Hello Elementor theme is active: the sync loads Composer's `InstalledVersions` class from its own copy before running, instead of from Elementor's autoloader, whose folder Composer was replacing.
- 102f040: Assigning a nav menu location to a menu that does not exist, or naming a location the active theme does not register, now answers a 400 naming it instead of a 500.
- 5290c9c: A function declared outside the class in a hook or route file, or a named function in a block's `render.php`, is now refused at push, with a message saying to make it a method. Either one could make every request (or every page using the block twice) a fatal "Cannot redeclare" that the CLI could not undo.
  
  The plugin also checks the body of a bracketed `namespace App { ... }` for code that runs at load time, as the CLI already did, and both refuse a `declare(...) { ... }` block, whose body runs at load time too.
- a588cfc: A hook, route, block render file or child theme file the plugin writes, replaces or deletes is now dropped from OPcache right away. Before, a site with OPcache revalidation delayed or off (`opcache.validate_timestamps=0`) kept running the old copy, so a removed or rolled back hook stayed live.
- 6782600: An option with `"autoload": "auto"`, `"auto-on"` or `"auto-off"` (what `lps option add` writes when WordPress chose the autoload itself) now leaves the autoload decision to WordPress on push (WordPress may reevaluate it when the value changes) instead of forcing an autoloaded option, and `lps diff` no longer reports it as drift. An unknown autoload value is refused with a 422.
- b9e7272: `lps form push` no longer strips `<script>`, `<style>`, `on*=` handlers or `javascript:` links from a form silently: it refuses, naming the form, each field and what would be removed, and `--overwrite` pushes it stripped. `lps form diff` shows the removal before any push. An option name with a space or a non-ASCII character is now written under its real name instead of its percent-encoded one, which created a new option on every push. `lps option add` refuses a name that starts or ends with a space.
  
  Breaking: a site whose stored API namespace is a WordPress core one (such as `wp/v2` or `wp-site-health/v1`) now falls back to `loopress-api/v1` after the upgrade, so its routes move without a push. Choose a permitted namespace and update the consumers of those routes before upgrading.
- dfd100a: `lps page push` creates a new page that uses a page template of the active theme again. It was refused with "Page template is not offered by the active theme", the very template it listed, while updating an existing page worked.
- 9c3bee7: Pushing a page with a template the active theme does not offer now answers 422 instead of 500, listing the available templates and, when the template exists in the inactive Loopress child theme, pointing to `activateChildTheme` and `lps theme child activate`.
- d817dea: The admin screen's frontend is linted more strictly (unawaited promises, hooks dependencies, no warnings allowed).
- 03815ed: `lps plugin push` and `lps plugin rollback` now delete the folder of a WordPress.org plugin or theme they uninstall: Composer used to drop it from `composer.lock` and leave its files in `wp-content/plugins`. A Composer run that drops a package from the lock but leaves its folder on disk now fails with the folder's path instead of reporting success.
- 4012c58: A push no longer rewrites the code the site already holds. `lps hook push` and `lps route push` leave out of their batch the files that match the site (`hooks: 3 unchanged`), `lps theme child push` writes nothing when every template, part and stylesheet matches, `lps app push` neither uploads nor commits a build the site already runs, and `lps composer push` does not run Composer when the site's `composer.json` and `composer.lock` match yours (`--force` still runs it). None of them saves a rollback snapshot when it wrote nothing, so `rollback` still undoes the last real change. On the plugin side, committing the build an app already runs no longer deletes the grace files of the build before it.
- de14735: A Composer push now installs `require-dev` only when the site's own environment type is `local`. On any other type, including an unset one (`production`), the push is refused with a message naming the type, whatever the CLI's `loopress.json` says.
- b2339a4: With WPCode, a pushed snippet now runs, and a deactivated or removed one stops: WPCode runs snippets from a cache only its own editor rebuilt, so the site kept running the snippets it had before the push. Every snippet write rebuilds it now. A snippet description keeps its HTML, line breaks and `%xx` sequences, stored as WPCode's own editor stores the note. A snippet in a WPCode location Loopress has no name for (before the content, a WooCommerce hook...) is now reported with that location instead of the type's default one.
- 0791854: Writes now do what they report. A page push with a template the active theme does not offer is refused before the page is created or updated. `lps snippet rollback --json` prints only its JSON on stdout, so the MCP `snippet_rollback` tool works, and `restored.removed` lists only what was deleted. `lps content copy` reads every post and term from the source before emptying the local site, and refuses a source that is the same site as `local`. `lps diff` is clean after `lps pull` when the site's `composer.json` holds the plugins a plugin push wrote. On Loopress Light, `lps push --skip-unsupported` skips a missing ACF instead of failing on it, and the hint says to install it in wp-admin.

## 2026.23.0

### Minor Changes

- 764f45d: The Code tab now lists, read-only, the pages, patterns, block templates and parts, dynamic blocks and snippets Loopress pushed, each with the command that changes it, block templates edited in the Site Editor and blocks that fail to register or render flagged. On the Overview, each pushed resource names its `lps <resource> rollback` command, the drift warning offers rollback next to pull and push, and the "Not tracked" tooltip gives the reasons a resource can't be compared with its last push.
- 41d831d: The Config tab lists only Loopress post types, taxonomies, meta keys and roles (plus any conflict) by default, with a "Loopress only" toggle that shows the number of hidden rows and lists everything on the site when turned off. WordPress core meta keys such as `footnotes` now show "WordPress" as their source instead of "Theme or plugin".
- 2270a9f: Loopress Full now detects when a library of your `composer.json` is served by another copy, usually another plugin's own unprefixed `vendor/`: your hooks and routes then run that version, not the one Composer installed. `GET loopress/v1/composer/diagnostics` lists each one in a new `collisions` field (library, class checked, file serving it, plugin and its version), and the Platform Diagnostics banner and Site Health show it as a `library_collision` issue. The check reads what PHP would load, through Composer's autoloaders, without loading any class.
- b3db6eb: Loopress no longer shares a library with other plugins. Every library bundled in Loopress Light and Full is now prefixed under `LoopressVendor\`, Composer included, so another plugin bundling its own copy of the same library can no longer break the site (psr/container 1.0), fail every `lps composer push` (react/promise 2.x), or take over Loopress' crash reporting (Sentry). Composer now runs on the server without plugins: Loopress places `wordpress-plugin`, `wordpress-theme` and `wordpress-muplugin` packages itself, following `extra.installer-paths`, and refuses any other Composer plugin. Breaking for a hook that used a library Loopress bundles without requiring it in its own `composer.json` (`GuzzleHttp\Psr7`, `Psr\Log`, `Symfony\Component\Filesystem`, or `Composer\Semver` in Full): that class is not found anymore, add the library to your `composer.json`.
- 9090ab7: The plugin's row on the Plugins screen has a Settings link to the Loopress page. Before the first push, the Overview's "Connect your repository" block ends with `lps pull` instead of `lps acf pull`, which needed ACF. Loopress Light shows its admin bar link in wp-admin only, and its intro and the Full description name the same list of resources.
- 02dc093: Loopress Full's row on the Plugins screen now lists what deleting the plugin removes from `wp-content/loopress/`: the number of API routes, hooks, blocks and apps, and the Composer vendor folder. It shows only when one of them exists, and only to users who can delete plugins.

### Patch Changes

- 4aad24e: The Loopress admin page is easier to use with a screen reader: copy buttons are named by their action ("Copy URL") instead of by the text they copy, and announce "Copied" politely. Slugs and keys no longer look like links, and "Not tracked" is a pill like the other two sync states.
- f77bc35: `GET capabilities` reports `integrations.acfVersion`, the version of the ACF loaded on the site (null when none is), so the CLI can tell an ACF older than 6.1 from a missing one.
- 618d79f: The Loopress admin page reads better on a phone: the header actions wrap below the title instead of being cut off, table cells no longer split words letter by letter (wide tables scroll instead), the drift warning names at most three resources then "and N more", and the tab strip shows a shadow on its right edge while more tabs are hidden past it.
- d8ea5a9: The Dependencies tab is read-only again on a production site and under `DISALLOW_FILE_MODS`: the admin page now receives its flags as real booleans, so "Add a package" and "Remove" no longer show where the server refuses them, the read-only notice shows instead, and an autoload error no longer tries a repair that cannot run there.
- dd45874: The Loopress admin page and the plugin descriptions use one word per idea: "REST routes", "Composer packages", "pushed" and "your repository". A push made at the current second, or a few seconds ahead of the browser clock, now reads "just now" instead of "in less than a minute".
- 7fc5472: When a push of API routes or hooks is interrupted while it swaps the new files in (the PHP process killed between its two renames), the `api/` or `hooks/` folder no longer stays missing until the next push: the next request that loads them (any page for hooks, a REST request for API routes) restores the previous files from their `.old-*` backup and logs it.
- c55adb1: The crash reports and usage statistics questions now ask the same way: one question, "Turn on" and "No thanks" with the same weight, and the full list of what is sent before you decide. The console site report card, still connected with an environment token and the Connect button, asks the same question and lists what is sent above the token field. The crash reports toggle in Settings says "Not decided yet" while the question is still open.
- b1ebbab: `lps content copy` now brings the source's site logo and site icon to the local site, instead of leaving them pointing at a deleted image.
- e63bd68: A `#[Cron]` with a custom `hook:` that another plugin already scheduled is no longer recorded as yours: removing the hook file or uninstalling Loopress leaves that event alone.
- 2e76007: A site's `composer.json` no longer requires `composer/installers` or allows it in `allow-plugins`: Composer never ran it on the server, Loopress places WordPress plugins and themes itself from `extra.installer-paths`. Both entries left by an earlier push are removed on the next one.
- aa7602c: Front-end pages no longer run extra database queries for Loopress settings: the options the plugin reads on every request are created up front and kept in WordPress's autoload cache, and the apps folder guard is only rewritten in wp-admin once it exists.
- a629445: `hide-title` hides only the page's own title block, in the plugin and in a plugin from `lps eject`. It no longer hides the post titles of a Query Loop on the same page.
- 3c1d2f7: On a multisite network, the routes that write code or files (hooks, API routes, the API namespace, dynamic blocks, apps, Composer, snippets, the child theme) and theme activation now require a super admin. Every site of a network shares the same `wp-content/loopress/` and themes folders. Single sites keep their usual capability: `manage_options`, or `switch_themes` for theme activation. `GET capabilities` reports `multisite`.
- 403f04e: The admin page's tabs are now links in the page header (native WordPress admin navigation), so the browser's back and forward buttons and a copied tab URL work without remounting the page, and the sticky header no longer depends on generated class names.
- e2cd087: Loopress Full now caches its compiled dependency container, as Light already did, instead of wiring it again by reflection on every request. Each edition gets its own cache folder, and that folder is now protected against direct HTTP requests by an `index.php` and a deny-all `.htaccess`.
- 36b64a3: The Loopress admin page keeps its header and tabs when one tab fails to render: the tab shows the error with a "Reload this tab" button instead of blanking the whole page. Lists that fail to load offer "Try again", and the Overview shows the server's message when the push history cannot be loaded.
- def8992: `GET loopress/v1/capabilities` now lists the same features under `resources` and `modules`; `modules` will be dropped in a later release. The environment token field in Settings → Console and its error messages say "environment token" ("This is not an environment token", "revoked or rotated"), a failed Composer run answers "Composer push failed." and the log of a file loaded without an ABSPATH guard says "pushed outside".
- 2a3faa7: Crash reports no longer include source lines or function arguments from the stack trace, and file paths are relative to the WordPress folder (the bare file name outside it), and the request URL is cut down to its path, without the host. Errors raised in a pushed API route, hook or block are never reported, only errors raised in the plugin's own code.
- e46e73c: On a multisite network, the sweep of leftover `lps-temp-*` administrators now deletes the network account too, instead of only removing it from the current site, unless another site of the network still uses it.
- e4be900: On a multisite network, `lps theme activate` now refuses a theme that is not enabled for the site, with a 403 and a message, like wp-admin does. The Loopress child of an enabled theme is enabled for the site when it is activated, so `lps theme activate` and `activateChildTheme` keep working.
- 02edd1e: A `#[Cron]` method removed from a hook file, or a hook file removed altogether, no longer leaves its event scheduled forever: the next request unschedules it. A file that fails to load keeps its events. Uninstalling the plugin unschedules every event hook files scheduled.

## 2026.22.0

### Minor Changes

- 89d12ed: The capabilities endpoint now reports the site's WordPress and PHP versions, which the CLI records as `runtime` when pulling a production environment.
- 8e8c816: The site report sent to the console by Loopress Full now lists, for each resource pushed with the CLI, the date of its last push and whether it changed on the site since. Never the content, the user who pushed or the Application Password name.
- 0dd7c2f: New admin-only REST routes under `loopress/v1/snapshots` store, list, read and clear the before and after state of each push in the site's own database table (last 10 per resource, 1 MiB per snapshot, rows tied to the site URL), so a rollback and the outside-edit guard can work from CI, another machine or MCP once the CLI uses them.

### Patch Changes

- 350ae09: Committing an app build now saves the new manifest before removing the previous build's stale files, so a failed commit no longer leaves the stored manifest pointing at deleted files.
- 881f449: Composer's home and cache no longer live in the server's shared temporary folder.
- 827c057: A push of API routes or hooks that would take the directory over the total size budget (8 MB by default, `loopress_max_files_total_bytes` filter) is now refused with an error naming the budget and the resulting size, and nothing is written. Before, the push reported success while the files past the budget were skipped at load time.
- 29c5880: The push history no longer reports every resource as changed after an update of ACF, WPForms, WordPress or Loopress, or after the site was cloned to another URL: a resource whose last push was taken on another version or another URL now shows as not tracked until the next push. Two pushes at the same moment also no longer lose a history entry.
- 7dbe894: The admin screens and the readme call REST routes "REST routes" instead of "API routes". The REST endpoints and the module id are unchanged.

## 2026.21.0

### Minor Changes

- 297cecb: Loopress Full's anonymous usage statistics are now off until an admin turns them on. The activation notice asks with "Turn on" and "No thanks", and no ping is sent before it is answered.

### Patch Changes

- 46cbe6c: The Loopress Light listing on wordpress.org now has four screenshots: the admin page with its CLI pairing instructions, an ACF field group next to the JSON file `lps acf pull` wrote, the `git diff` after an edit in wp-admin, and `lps diff` before a push. They appear at the next Light release.
- 8a55cb3: The Loopress Light readme on wordpress.org now links to the full documentation and examples at loopress.dev/light, and lists two more tags. It takes effect at the next Light release.
- c492490: The options resource now also refuses to read an option whose value holds a well-known credential format (about a hundred, from gitleaks' prefix-based rules: Stripe, GitHub, Slack, AWS, Google API, OpenAI, Anthropic keys, PEM private keys, ...), including inside a settings array, so a live key under an innocent option name no longer ends up in the JSON you commit. The error names the format and the path inside the value, never the value, and the `loopress_option_readable` filter overrides it.
- 67b40ff: Crash reports now carry only what the consent card lists: the error, its stack trace, the Loopress version, the environment, and the request method and path. The server name, request bodies, headers, cookies and query strings are no longer sent, and the card lists every field.

## 2026.20.0

### Minor Changes

- 0875324: Installing, updating, removing and repairing Composer packages from wp-admin now works only on sites whose environment type is `local` or `development`, on the REST routes themselves and in the UI. Anywhere else (WordPress reports `production` when the type is not set) those routes answer 403 and the Dependencies tab lists the installed packages read-only: change dependencies in the repo and run `lps composer push`. The API routes namespace is now read-only in wp-admin: set `api.namespace` in `loopress.json` and run `lps api push`.

## 2026.19.0

### Minor Changes

- bdfe657: Loopress Full can be connected to the Loopress console: paste a site token under Settings, Console, and the site reports its WordPress, PHP and Loopress versions, installed plugins, pending updates and Site Health counts twice a day. Saving the token sends a first report and shows whether it was accepted. Disconnect, a settings reset or uninstalling the plugin deletes the token and stops the reports. Loopress Light never sends anything.

### Patch Changes

- 8bafdc8: Updates dependencies to pick up security fixes, including `tty-table` 7 behind `lps option list` (its table output is unchanged).

## 2026.18.1

### Patch Changes

- 14a9b03: When the plugin runs from a source checkout, skip the anonymous usage ping and show "dev" instead of the stale committed version in the admin header and admin bar.
- bc691d3: The wp-admin screen of Loopress (Full and Light) now fits phones and tablets: no sideways page scroll down to 360px, wide tables scroll inside their own card, headers and action bars wrap, and the tabs scroll under 600px.

## 2026.18.0

### Minor Changes

- 0bf479c: Dynamic blocks (Loopress Full): `lps block push | pull | list | diff | rollback | rm` and the `block_*` MCP tools deploy `blocks/<slug>/` folders (`block.json` + `render.php`, optionally `style.css` and `view.js`) registered as the server-rendered block `loopress/<slug>`. Each block's CSS and JS load only where it renders, it works inside a Query Loop, and a `render.php` that throws renders nothing instead of breaking the page. `lps push`, `lps pull`, `lps diff` and `lps validate` include them.
- 4613ded: Loopress Light no longer breaks the aggregate commands. `GET loopress/v1/capabilities` now lists the site's `modules`, and `lps pull`, `lps push` (dry run included), `lps diff` and so `lps promote` skip a Full-only step ("needs Loopress Full") when the project has no files for it. When it does, `lps push` refuses before pushing anything, `lps pull` and `lps diff` report it. `lps push` and `lps theme push` skip templates and parts when the project has none, even with `activateChildTheme` (use `lps theme activate` for an empty child), and `lps theme template push` alone refuses with "Nothing to push". The removed SEO module warning is gone.
- da7d681: The plugin now exposes `loopress/v1/capabilities` (edition, version, environment type, ACF/form/snippet integrations, active theme and Loopress child theme), and the CLI requires it: an older plugin is asked to update. `lps push` refuses upfront, with the fix, when the project uses snippets, forms or ACF the site can't hold, instead of failing at that step after pushing everything before it. New `lps theme activate` (the Loopress child theme by default, which starts from its parent's theme mods and Global Styles) and `"activateChildTheme": true` in loopress.json to keep the child active on `lps theme template push`. Global Styles keep the parent's file name while the child is active. `lps content copy` activates locally the theme and plugins active on the source. `lps doctor` reports the site's capabilities.

## 2026.17.1

### Patch Changes

- ac984c0: `lps diff`, push dry runs and the outside-edit check no longer report drift on ACF field groups or Global Styles that are in sync. ACF stores every setting with its default (`wrapper`, `aria-label`...), which a hand- or agent-written field group leaves out: the local files are now compared as the site would store them, through a new read-only plugin route (`POST loopress/v1/acf/normalize/<type>`) that runs them through ACF's own validation without saving anything. Global Styles now compare a preset list and its origin-keyed form (`palette: [...]` and `palette: {custom: [...]}`) as the same, and a `var:preset|color|base` reference as its `var(--wp--preset--color--base)` expansion, the two forms WordPress rewrites on save. With a plugin older than this release, ACF files are compared as written, as before. If the site can't be read for the outside-edit check after an earlier push, the push now stops instead of skipping the check.

## 2026.17.0

### Minor Changes

- fcf44bc: A **Loopress** link in the WordPress top bar, for administrators. Hovering it shows the plugin version, the environment type, and the last push.
- ad06a9a: `lps page push` can now take over a page with the same slug that Loopress did not create, instead of refusing it. It lists those pages and asks once, or takes them over directly with `--overwrite` (required in CI and through the MCP server). The page keeps its URL and ID, so menus, links and SEO data keep working, and its original content is saved as a WordPress revision first.
- df54b2d: A push's dry run now says what it would change: each local item is `created`, `changed` or `unchanged` against the site, in the human output and under `changes` in `--json` (existing fields are kept). `lps acf push` also names the fields added, changed or removed in a changed field group, and `lps theme template push` lists templates, parts and CSS files separately, with `removed` for a file the child theme would drop. `lps push` and `lps theme push` now return each step's own result. The MCP push tools' previews are these results, and their descriptions now tell the agent so. The plugin's child theme endpoint reports a hash of each CSS file, so the dry run can tell whether the theme CSS changed.
- 33baa84: Loopress Full now discloses its anonymous usage statistics in a wp-admin notice right after activation, with equal "Keep it on" and "Turn it off" buttons, instead of only in the Settings tab. The notice disappears once an administrator answers, either here or in Settings.

## 2026.16.0

### Minor Changes

- 60ef881: Content export and import endpoints for `lps content copy`, in both editions. The import deletes the site's posts and terms, so it only runs on a site whose environment type is `local`. After an import, images missing locally are served from the source site's uploads URL.
- 5bb3a54: The last error a hook method threw while running is now kept per file (method, message, time), and returned as `runtimeError` by the hook list endpoint while the file is still the version that threw it. The same error is written at most once a minute. Until now it only went to the PHP error log.

### Patch Changes

- ef30ef3: Admin page redesign:
  
  - Every block of every tab now sits in its own white card, so all tabs share one look. Recent pushes on Overview is a table, Settings groups both data-sharing toggles in one card, and Dependencies stacks "Add a package" above "Installed packages" (the table no longer overflows its card).
  - Overview now repeats every issue the other tabs raise: server configuration, Composer platform problems, security advisories and abandoned packages, code files that failed to load, and Loopress declarations skipped because something registered the same slug first.
  - Code tab: "View source" on API routes and hooks opens the file in a drawer on the right, with a copy button, instead of expanding it inline, with PHP syntax colors.
  - Config tab: Loopress-owned post types, taxonomies, roles and meta keys stand out in the Source column. When ACF or a form plugin isn't installed, its section shows a quiet note instead of a red error, and the admin page no longer retries requests the server refused with a 4xx.
  - The page header no longer slides under the WordPress admin bar when scrolling.
  - The API routes namespace moves from under the routes list to the Settings tab, and to a gear popover in the API routes card header.
  - A **Check for updates** button in the page header asks GitHub right away instead of waiting for the twice-daily check, and offers the update when there is one. Dashboard → Updates' **Check again** now really asks GitHub too.
- b4e6151: Post types from `cpt/` and taxonomies from `taxonomies/` are now registered on `init` priority 9 and 8 (was 20 and 19), before the default 10. Plugins that read post types during `init` and cache them, like Rank Math for its sitemap settings, now see them. A slug another plugin registers again later is still reported as a conflict.
- 90779f2: API route and hook files are now syntax-checked with PHP's own parser before they are written, so a broken file is refused at push time on every host, Local by Flywheel and managed hosts included, instead of only where a `php` binary is on the PATH. A menu item pointing at a page or term missing on the site answers 422 instead of 500, and an empty menu item description no longer reads back as a single space, which showed as drift after every push. A static page holding an empty enclosing shortcode (`[tabs][/tabs]`) that runs `the_content` on its inner text no longer recurses until a 502: a nested `the_content` run for the page being rendered gets nothing back instead of the page. A form in the trash now counts as gone for `lps form push`, which recreates it, instead of updating it in the trash and reporting a successful push. A Composer sync with no package at all, on a site that never had one, no longer fails with a 500 ("require : Array value found, but an object is required"): an empty `require` is written as `{}`.

## 2026.15.0

### Minor Changes

- 03d3da0: The Loopress admin page opens on a new Overview tab, in both editions: what was pushed to the site from your repository, when, by whom and through which application password, and whether each resource changed on the site since its last push, outside the CLI. Before the first push it shows how to connect the CLI, with the site's URL ready to copy. Once a resource has been pushed, its own WordPress screens (ACF, Menus, WPForms, Code Snippets, WPCode) warn that changes made there are overwritten by the next push. A new Config tab lists, read-only, the configuration Loopress syncs (ACF objects, menus, forms), next to the Code tab for deployed code. Loopress Light's page gets the Overview and Config tabs instead of a static introduction.
- 33df017: The Loopress admin page is reorganized into three tabs: Dependencies, Code (API routes, hooks and single-page apps, read-only) and Settings. The site's environment type now shows next to the title, and on a production site installing, updating or removing a Composer package asks for a confirmation first. `DISALLOW_FILE_MODS` is now respected: Composer dependencies become read-only in the admin, and every Composer endpoint that writes files answers 403, `lps composer push` included. Platform and webserver checks moved out of the removed Diagnostics tab into Tools > Site Health, and only show on the Dependencies tab when they find something. The Code tab adds a source view and a copyable URL for each API route, a copyable shortcode for each app, and when each named cron runs next. The update banner is gone, since updates already appear on the Plugins page.
- a1a5147: Custom post types can now be declared in code: each `cpt/<slug>.json` file in your repository holds the `register_post_type()` arguments, and the plugin registers it on every request, in both editions. Arguments WordPress would run as code (`register_meta_box_cb`, the REST controller classes) are refused, and a slug already registered by a theme or another plugin is skipped, never overwritten. Permalinks are refreshed once after a change. The Config tab lists every post type on the site with where it comes from (Loopress, WordPress, ACF, CPT UI, a theme or plugin), its published count, and a Conflict badge for a skipped Loopress one.
- 049d127: Post meta keys can now be declared in code too, in both editions: each `meta/<post-type>.json` file maps meta keys to their `register_post_meta()` arguments (type, single, default, REST exposure), `post` and `page` included. Arguments that would run code (`sanitize_callback`, `auth_callback`, `show_in_rest.prepare_callback`) are refused, so are an unknown type, a default of the wrong type, and an array or object exposed in REST without a schema. A key already registered elsewhere is skipped. Only the keys are synced, never their values. The Config tab lists the registered meta keys per post type, and flags a key sharing its name with an ACF field.
- 22894f6: Breaking: the SEO module is removed from both editions, with its `loopress/v1/seo/*` REST routes and the redirects list in the Config tab. The plugin no longer reads or writes Rank Math or Yoast SEO data directly. Their site-wide settings stay syncable as a regular tracked option (`rank-math-options-titles` or `wpseo_titles`) through the options endpoints.
- cd4b340: Custom user roles can now be declared in code, in both editions: each `roles/<slug>.json` file holds a role's name and capabilities. Loopress adds the role in memory on every request and never writes it into the saved roles, so the file stays the only source of truth and removing it really removes the role. Built-in roles are reserved, and a role already saved on the site is skipped. The Config tab lists every role with its number of users. Loopress Full also registers block patterns from `patterns/<slug>.html` files as `loopress/<slug>`, so a `<!-- wp:pattern {"slug":"loopress/<slug>"} /-->` reference in a page, template or part renders the current version.
- 66790cb: Taxonomies can now be declared in code too, in both editions: each `taxonomies/<slug>.json` file holds the `register_taxonomy()` arguments plus `object_type`, the post types it attaches to. Same rules as custom post types: arguments that would run code are refused, so are values of the wrong type, a slug already registered elsewhere is skipped, and permalinks are refreshed once after a change. Only the taxonomy is synced, never its terms. The Config tab lists every taxonomy on the site with its source, the post types it's attached to and its number of terms.
- b87fa13: Loopress Full now removes, every hour, any temporary administrator account left behind by an interrupted `lps project config` install, once it is more than 15 minutes old. Until then, administrators see a wp-admin notice naming it. Only accounts matching both the `lps-temp-` username prefix and the `@lps-temp.invalid` email are touched.
- 7139fd8: The Loopress child theme now carries the project's theme CSS. Its `style.css` is loaded on the site and in the editor, inlined when small, and each `blocks/<namespace>/<block>.css` is loaded with `wp_enqueue_block_style()`, only on pages that render that block. Only while the child is the active theme. Fonts and images go to the child's `assets/`, nothing else can be written there.

### Patch Changes

- cb1fb49: The usage ping now sends the site's UTC offset (for example `+02:00`) when no city is picked under Settings → General, instead of an empty timezone. WordPress defaults to an offset, so most sites sent nothing.

## 2026.14.0

### Minor Changes

- cb29aee: Form sync (WPForms) now ships in Loopress Light too, not only Loopress Full: `lps form pull` / `push` / `list` work against a site running the wordpress.org edition. Every value in a pushed form (field labels, descriptions, the HTML field's content) is now stripped of active content, the same way ACF and SEO already were: script and style tags, inline event handlers, and `javascript:` URLs are removed, other HTML is kept as is.
- cc5ede1: Options that store a page ID (EDD's checkout pages in `edd_settings`, WooCommerce's `woocommerce_shop_page_id`...) can now be synced between environments. Declare them in the option file with `"refs": {"purchase_page": "page"}`, then `lps option pull` writes the page's path instead of its ID, and `lps option push` turns it back into the ID of that page on the target. A page missing on the target fails the push for that option with a clear message.
- bc3e474: Loopress Full now sends an anonymous usage ping, at most twice a day, alongside its update check: a random site identifier, the Loopress, WordPress and PHP versions, the site language, timezone, and environment type. Never the site URL, an email, content, or the plugin list. On by default, switch it off under **Settings → Send anonymous usage statistics**. Loopress Light is unchanged and sends nothing.

### Patch Changes

- cc5ede1: Menus and SEO meta now find child pages. A menu item pointing to `account/profile` used to fail on push with `No "page" post with slug "profile" was found`, and SEO meta for a child page did too. `lps menu pull` now writes a child page's full path (`account/profile`), so menu files pulled before this change get a one-time diff. A bare slug still works when exactly one page has it; when several do (`account/profile` and `team/profile`), the push fails with a 409 listing the paths to choose from.
- 426df4b: `full-width: true` now reaches the true edge on Twenty Twenty-Five's page template: the side padding of the template's own wrappers around the content (`<main>` and its group) is dropped too, on any block theme. The header and footer keep theirs, and the template's vertical spacing is unchanged.
- 72457e5: Listing options no longer fails with a fatal error when WordPress cannot reach its database at that moment: the list comes back empty instead.
- a40d6da: Composer package search (Loopress Full) now says "Unable to fetch versions for this package." when the version lookup fails, instead of the misleading "No stable versions found."
- 426df4b: Template and part file names now accept `_`, like the post type and taxonomy slugs the template hierarchy embeds: `templates/taxonomy-download_tag.html` or `templates/single-my_type.html` no longer stop `lps theme template push`. Page file names keep their stricter rule.
- a40d6da: Marked as tested up to WordPress 7.1, and cleared the remaining WordPress Plugin Check errors so the plugin keeps showing up in wordpress.org searches.

## 2026.13.0

### Minor Changes

- 4d1c8af: Apps can now stop other sites from embedding their files: set `"crossOrigin": "same-origin"` (or `"same-site"`) in `loopress.app.json`, and on `lps app push` the plugin writes an `.htaccess` in the app's folder that sends `Cross-Origin-Resource-Policy` with every file. It overrides a site-wide `cross-origin` value set by a security plugin, and is removed when the setting is dropped. `lps app pull` keeps the setting, and `lps app push` warns when it was not applied (plugin too old, or an app `.htaccess` the site owner manages, which is left untouched). Apache and LiteSpeed only (nginx ignores `.htaccess`).
- 20a406c: Block templates and parts: `templates/<slug>.html` and `parts/<slug>.html` are written by `lps template push` as the files of a child theme of the active block theme, `<parent>-loopress`, the parent staying untouched. Any template of the hierarchy can be overridden, and a template with a `title`/`postTypes` header becomes a page template a static page picks with its `template` header (no header or footer part gives a bare page). Edits made in the Site Editor are never overwritten and show up as drift in `lps template diff` and `lps diff`. Part of `lps push` (before pages), `lps dev`, `lps init` and `lps validate`. MCP gains `template_push`, `template_list` and `template_diff`.

### Patch Changes

- 4d1c8af: `lps app pull` no longer overwrites an existing `loopress.app.json`: files go into its `assetsDir` and its `entry` is kept, so an app with a custom build folder or an explicit entry can still be pushed after a pull. The `.htaccess` files Loopress writes under `wp-content/loopress/` (`apps/`, `vendor/`) are now updated when a new plugin version changes them (for example the `nosniff` header on apps), instead of only being written once. The rewrite is atomic (temp file + rename), so a request never sees half-written rules. A file whose first `# Loopress:` line was removed is left alone.
- eb417c3: The Loopress Light readme now lists menu and option sync, which Light already ships, along with the option read/write safeguards.

## 2026.12.0

### Minor Changes

- d043549: A nested `api/orders/index.php` is now the `/orders` route instead of being silently ignored after a successful push. A root `api/index.php` is refused at push time (it's the directory's anti-listing guard, and `/` is the namespace discovery index), and two files resolving to the same route (`orders.php` and `orders/index.php`) are refused at push, or skipped and reported by `lps api list` when deployed another way. Pushing a published `pages/home.html` now makes it the site's front page (Settings > Reading), replacing the previous one; switching it back to draft reverts the site to its latest posts.

### Patch Changes

- bb32133: Serializes every write to `wp-content/loopress/api/` and `hooks/` (batch pushes, single-file pushes, deletions) behind a per-directory lock. Two overlapping `lps api push`/`lps hook push` runs shared one staging directory: the second could end up committing a staging directory holding only its own files, deleting every other route or hook from the site. A second push now waits for the first and starts from its result. If the lock itself can't be taken (for example `wp-content/loopress/` not writable), the request now fails with a JSON 500 carrying the reason instead of a PHP fatal error.

## 2026.11.0

### Minor Changes

- b60df46: Adds static pages (Loopress Full only): a `loopress/v1/pages` endpoint that creates or updates a WordPress page from hand-written HTML, stored in a hidden post meta and rendered inside the active theme through `the_content` (no `wpautop`). Pages managed this way get a "Managed by Loopress" badge and can no longer be edited in wp-admin; trashing stays possible. A push is refused, with nothing written, on a page Loopress didn't create, a trashed page, a slug WordPress would rename, or HTML over the `loopress_max_file_bytes` / `loopress_max_files_total_bytes` limits.

### Patch Changes

- b60df46: Adds `#[Hidden]`, a class-level attribute for route files: every verb in the file is excluded from the `/wp-json/{namespace}` discovery index (`show_in_index => false`, WP core's own flag) while the route keeps dispatching normally. Useful for a route whose response shape isn't a fixed REST resource, a GraphQL endpoint or an HTML-serving page.

## 2026.10.1

### Patch Changes

- 71e7243: Wraps route verb callbacks (`get()`, `post()`, etc.) in a try/catch so an uncaught exception returns a clean 500 response instead of fataling the request. WP core's own dispatch (`WP_REST_Server::respond_to_request()`) has no try/catch around the route callback, unlike `permission_callback` and `headers()`, which `RouteLoader` already wrapped for the same reason.

## 2026.10.0

### Minor Changes

- c15b4b9: Makes `api push` and `hook push` atomic (#236). Previously, `pushFile()` sent one independent HTTP PUT per file: a push of N files that failed partway through (network error, a stale `expectedRevision`, a class collision, a syntax error on file K) left files `1..K-1` already live on the site and `K..N` untouched, a mixed state discoverable only after the fact via `lps diff`.
  
  `AbstractFilesDirectory` gains a batch staging API (`beginBatch`/`stageWrite`/`stageDelete`/`commitBatch`/`abortBatch`): a batch stages into an inactive sibling directory seeded with a copy of every currently live file, and `commitBatch()` swaps it into place with a directory `rename()`, atomic on the filesystems WordPress actually runs on. `AbstractFilesController` gains a `POST {routePath}/batch` endpoint that validates and stages every file (and every `--prune`d filename) of one push, and only calls `commitBatch()` once every single one has succeeded; any failure aborts the batch and leaves the live directory completely untouched.
  
  `api push`/`hook push` now send one batch request instead of N sequential PUTs, folding `--prune` into the same atomic swap rather than a separate round of DELETEs after the fact. The single-file `PUT`/`DELETE` endpoints are unchanged, still used by `lps <resource> rm` and any direct API integration.
- 9b3647d: Loopress Full now updates through WordPress's native Plugins page flow (the "update available" notice, "Update now" link, and bulk updater), instead of requiring a manual re-upload of `loopress-full.zip`. WordPress fetches the zip directly from the matching GitHub release, using the same GitHub lookup the update-available notice already relied on.
- 1607fc5: Adds a `menu` resource for syncing WordPress navigation menus and menu locations. The plugin exposes `loopress/v1/menus` and `loopress/v1/menu-locations` REST endpoints, resolving menu items by identity (post type/taxonomy + slug) rather than raw object ids so they remain portable between environments. The CLI gains `lps menu list/pull/push/diff`, wired into `lps push`/`lps pull`/`lps diff`/`lps init` and local file validation, and the MCP server gains matching `menu_push`/`menu_pull`/`menu_list` tools.

### Patch Changes

- 6f5bc6b: Extends #234's conditional write to the `acf` resource: `lps acf push` now closes the WordPress-side race a write can still land in for field groups, post types, taxonomies, and options pages, the same way it was already closed for `option` in #235.
  
  `GET /acf/{type}/{key}` now returns a `revision` (a content hash of the exported object, excluding fields ACF itself computes such as `modified`). `acf push` reads it right before writing each object, and sends it back as `expectedRevision`; `POST /acf/{type}` refuses the write (412) if the object's revision no longer matches, instead of silently overwriting whatever changed it in between. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero. The remaining 7 resource-state-backed resources (snippet, form, api, hook, seo, menu, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- d2be612: Extends #234's conditional-write pattern (introduced for `option` in #235) to the two file-based resources, `api` and `hook`, which share the same `AbstractFilesController`/`AbstractFilesDirectory` base classes.
  
  `GET /api-files` and `GET /hook-files` now return a `revision` (a content hash) per file, and `PUT` returns one too on a successful push. `api push` and `hook push` compute each file's expected revision from the remote listing already read for the push's own rollback snapshot, no extra network round trip, and send it back as `expectedRevision`; the server refuses the write (412) if the file's revision no longer matches, instead of silently overwriting whatever changed it in between. A file with no remote counterpart yet (a first push) has nothing to condition on, so it falls back to today's unconditional create. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero.
  
  The remaining 6 resource-state-backed resources (snippet, form, acf, seo, menu, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- e4f4b0d: Fixes a fatal error in `lps snippet list`/`pull`/`push` whenever the Code Snippets plugin is active. `CodeSnippetsSnippetProvider` called `Snippet::is_trashed()`, a method the current WPackagist release of Code Snippets (3.10.2) no longer has: trash state is exposed as the `trashed` property on `Code_Snippets\Model\Snippet` instead. Both call sites (`isTrashed()` and `trashedIds()`) now read the property, and the static-analysis stub is updated to match the real class.
- 9bd5f61: Extends #234's conditional write to `form`: `lps form push` now closes the same WordPress-side race that `option push` already closed.
  
  `GET /forms/{id}` (and the create/update responses) now return a `revision` (a content hash of the form's canonical state as reported by whichever form plugin is currently active, minus its `id` and its own save-bookkeeping fields). `form push` reads it right before writing each existing form, and sends it back as `expectedRevision`; `PUT /forms/{id}` refuses the write (412) if the form's revision no longer matches, instead of silently overwriting whatever changed it in between. A form with no local id yet (a first push) has nothing to condition on, so it falls back to today's unconditional create, same as `option push`. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero. The remaining resource-state-backed resources (snippet, acf, api, hook, seo, menu, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- 1d05edd: Continues #234's rollout: `lps menu push` now closes the same WordPress-side race that `option push` closed in #235, this time for the `menu` resource.
  
  `GET /menus/{slug}` (and the upsert response) now return a `revision` (a content hash of the menu's `name` and `items`). `menu push` reads it right before pushing each menu, and sends it back as `expectedRevision`; `POST /menus` refuses the write (412) if the menu's revision no longer matches, instead of silently overwriting whatever changed it in between. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero. A menu that doesn't exist remotely yet has nothing to condition on, so a first push is unchanged. The other 7 resource-state-backed resources (snippet, form, acf, api, hook, seo, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- bc2359c: Proof of concept for #234: `lps option push` now closes the WordPress-side race a write can still land in, on the one resource this lands on first (`option`).
  
  `GET /options/{name}` now returns a `revision` (a content hash of the value). `option push` reads it right before writing each option, and sends it back as `expectedRevision`; `PUT /options/{name}` refuses the write (412) if the option's revision no longer matches, instead of silently overwriting whatever changed it in between. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero. The other 8 resource-state-backed resources (snippet, form, acf, api, hook, seo, menu, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- 2e05f74: Closes the same race for `seo` that PR #235 closed for `option` (#234): `lps seo push` now conditions its writes on the active SEO plugin's (RankMath or Yoast) state at read time, instead of silently overwriting a change a different actor made on WordPress in between.
  
  `GET /seo/settings` now returns `{revision, settings}` (a content hash of the settings, wrapped so the hash never gets written back into wp_options as if it were a real Titles & Meta field), and `GET /seo/post-meta/{type}/{slug}` now includes a `revision` alongside `meta`, `slug`, and `title` (a content hash of that post's provider-prefixed SEO meta as a whole, since a write replaces the whole set, not just the keys a particular push happens to mention). `seo push` reads the relevant revision right before writing each settings file or post-meta file, and sends it back as `expectedRevision`; `PUT /seo/settings` and `POST /seo/post-meta/{type}` refuse the write (412) if the revision no longer matches, the same optimistic-concurrency check `option` uses. The revision is bookkeeping, never persisted to local files: `settings.json` and post-meta files on disk are unchanged in shape.
  
  The remaining resources tracked in #234 (snippet, form, acf, api, hook, menu, theme-styles) aren't covered yet.
- f1e8e61: Closes the WordPress-side race `lps snippet push` could still land in (#234), extending the conditional write introduced for `option` to the `snippet` resource.
  
  `GET /snippets/{id}` (and the `create`/`update` responses) now return a `revision`, a content hash of every field an update can change (code, active state, location, priority, and the rest). `snippet push` reads it right before writing each already-known snippet, and sends it back as `expectedRevision`; `PUT /snippets/{id}` refuses the write (412) if the snippet's revision no longer matches, instead of silently overwriting whatever changed it in between. A first push (no known remote id yet) is unaffected, it still falls through to a plain create. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap. The remaining resource-state-backed resources (form, acf, api, hook, seo, menu, theme-styles) aren't covered yet, tracked in #234.
- e4f4b0d: Fixes the stale-revision (412) error message showing literal `&quot;` instead of quotes in the CLI's terminal output. The message is only ever thrown into a REST JSON body and then read as `lps` stderr, never rendered as HTML, so it should not have been run through `esc_html()`. Affects options, snippets, forms, ACF objects, menus, and SEO post meta/settings.

## 2026.9.2

### Patch Changes

- 406eae1: Security: `POST /loopress/v1/composer/sync` no longer installs from a client-supplied `composer.lock`.
  
  The endpoint used to write the uploaded `lock` to disk verbatim and run `composer install`, which replayed it as-is: a crafted lock could point `dist.url` / `source.url` at attacker-controlled hosts (server-side request forgery) and regenerate `vendor/composer/autoload_files.php` from those archives, which the plugin then loads on every request (remote code execution). The lock is now advisory only. Composer always runs `update` and resolves the plugin-rendered `composer.json` against its own Packagist and WPackagist repositories; the uploaded lock is only parsed afterwards to report which resolved versions moved (`lockDrift` in the sync response).
  
  Also: every Composer invocation now passes `--no-scripts`, and the `lock` sync argument is capped at 5 MB.
- b28d36c: Security: bound the size of `api/` and `hooks/` files so one file can no longer take down `/wp-json/`.
  
  `AbstractFileLoader` tokenises (`token_get_all()`), then `require`s, every file in the directory on every request. With no size limit, a large enough file (or a large enough pile of them) exhausted memory, an uncatchable `E_ERROR` that 500s every REST route on the site, and the same blob would 500 the push that wrote it (LP-SEC-02 / F19 / F20).
  
  Now:
  
  - `PUT /api-files` and `/hook-files` reject a `content` over 512 KB with `413`, before anything tokenises it.
  - The loader skips any on-disk file over 512 KB (recorded in the load-errors option, surfaced in the admin tab), so a file planted outside the CLI breaks only itself.
  - The loader also stops once the directory as a whole passes an 8 MB budget, a last-resort guard against a runaway directory.
  - Both limits are filterable: `loopress_max_file_bytes` and `loopress_max_files_total_bytes` (each passed the subdir, `'api'` or `'hooks'`).
  - `list_files` returns `{filename, error}` without `content` for an over-limit file instead of reading it back.
  - `FileWriter::withGuard()` fails cleanly if the guard-placement regex bails on its backtrack limit, rather than misplacing the guard.
- d198555: Security: add `DELETE /loopress/v1/api-files` and `/hook-files` so a deployed route or hook can be removed through the product.
  
  Route and hook files live under `wp-content/`, outside the plugin directory, so deactivating the plugin never removed them. Before this, a file pushed by a leaked application password could only be cleared over SSH/SFTP (F3). `DELETE` takes `filename` in the query string, validated by the same rules as `PUT` (including the hooks-only "last segment must not be `index`"), returns `404` when the file is absent and `200 {"filename", "deleted": true}` otherwise, and clears any stale boot-time load-error entry for the removed slug.
  
  `uninstall.php` (Full edition) already removed the entire `wp-content/loopress/` tree; a comment now spells out that this is deliberate (api, hooks, vendor, apps, everything), so nothing Loopress wrote survives an uninstall.
- 69bdc0c: Security: surface which custom API routes run with no authentication (F1).
  
  `#[Permission(public: true)]` on a route's class or a verb method makes that code callable by anyone, with no login. There was no signal for it anywhere. Now the `GET /api-files` list and the `PUT /api-files` push response carry `public: true` for such a route (detected lexically by a new `PermissionScanner`, the file is never executed), and the plugin's **API Routes** admin tab shows a red **Public** badge on the row.
  
  Hooks are unaffected: they have no permission concept, so `HookFilesController` does not add the flag.
  
  Detection has two documented blind spots it does not flag: an aliased import of the attribute, and a `permission()` method that returns `true`.
- de7f283: Security: guard the generic `/loopress/v1/options/{name}` resource so a deployment token is not "read every secret / rewrite site behaviour over HTTP" (F10, F11).
  
  - `GET /options/{name}` now returns `403` for a name that looks like a stored secret (matches `secret`, `password`, `_pass`, `token`, `_key`, `_api_key`, `apikey`, `^auth_`, `nonce`, `salt`, `private_key`, `credential`). This is a best-effort denylist; the real control for a specific site is the new `loopress_option_readable` filter, or tracking only the options it needs.
  - `PUT` / `DELETE /options/{name}` now return `403` for a curated set of behaviour-changing core options (`default_role`, `users_can_register`, `siteurl`, `home`, `cron`, `uninstall_plugins`, `mailserver_*`, `db_version`, `initial_db_version`) and for any `loopress_*` option (owned by the plugin's own settings). Re-allow a specific name with the new `loopress_option_writable` filter.
  - New `ProtectedOptionException` (403), distinct from `ReservedOptionNameException` (409, still used only for the 3 names owned by the `plugin`/`theme` resources).
  
  A server-enforced allowlist ("only options declared in loopress.json are readable/writable") is the stronger fix and is tracked separately: it needs the tracked list synced to the server.
- b43b2c7: Security: the SEO, Forms and ACF sync resources no longer write unvalidated request bodies straight into storage other plugins render (F12, F13).
  
  - New `SyncSanitizer::stripActiveContent()` neutralises script/style blocks, inline event handlers and `javascript:`/`data:text-html` URLs in a string, leaving benign HTML and text byte-for-byte so a pull/edit/push round trip stays stable. Applied recursively to `PUT /seo/settings`, `POST /seo/post-meta`, and every string in an `/acf` import object, all of which are rendered into the public `<head>` or the block editor.
  - `POST` / `PUT /forms` no longer overwrites a form's `settings.notifications` / `settings.confirmations` unless the body carries `"allowNotifications": true`. When allowed, recipient addresses are validated with `is_email` and `sender_address` must be on the site's own domain, and message bodies are stripped of active content. New `FormNotificationException` (422). This closes the confirmed notification-hijack: repointing every submission to an attacker inbox with a spoofed sender.
  - `POST` / `PUT /seo/redirects` rejects a `urlTo` that points off this site unless the body carries `"allowExternal": true`, and constrains `status` to `active` / `inactive`. New `InvalidRedirectException` (422).

## 2026.9.1

### Patch Changes

- 755b390: Added `hooks/`, a new resource for declaring WordPress actions, filters, and scheduled (cron) tasks as plain PHP files, deployed with `lps hook push`/`pull`/`list` (and `lps push`/`pull`/`diff`, `hook_push`/`hook_pull`/`hook_list` MCP tools). One file, one class, public methods attributed with `#[Action(hook, priority, acceptedArgs)]`, `#[Filter(hook, priority, acceptedArgs)]`, or `#[Cron(recurrence, hook?)]` bind straight to `add_action()`/`add_filter()`/WP-Cron (a `#[Cron]` job is just an action bound to a schedule instead of an existing WordPress event). Unlike a REST route, a bound hook runs unconditionally for every visitor with no permission check of its own, so every callback is wrapped to catch and log rather than propagate; a filter additionally fails open, returning the original value on a throw. Loopress Full only, same as custom API routes.
- f0fe762: Added `options/`, a new resource for tracking individual WordPress options (`wp_options` rows) directly, agnostic of which plugin owns them: no adapter to write, unlike `seo/` which has to know Yoast's vs RankMath's option names and shape. `lps option list` shows every option name and autoload flag on the site (never values, so browsing stays cheap and never leaks a value by accident), `lps option add <name>` starts tracking one as a local file, and `lps option pull`/`push`/`diff`/`remove` work the tracked set from there (`push` is upsert-only, it never deletes an untracked option). Two safety rails: `active_plugins`/`template`/`stylesheet` are refused outright (already owned by the `plugin`/`theme` resources), and environment-owned or WordPress-generated options (`siteurl`, `home`, `db_version`, `cron`, `rewrite_rules`, `WPLANG`) default to `"readonly": true` in their local file, tracked and diffable but skipped by `push` unless explicitly overridden. Mirrored as `option_push`/`option_pull`/`option_list`/`option_add`/`option_remove` MCP tools.
- 55b5d6d: Removed the snippet provider migration feature: the **Snippets** admin tab and the `GET`/`POST /loopress/v1/snippets/migration/{direction}` REST routes are gone. Code Snippets and WPCode each ship their own import/export, so moving snippets between them no longer needs a Loopress screen. Snippet sync (`lps snippet pull/push/list` and the `/loopress/v1/snippets` routes) is unchanged.
- 1da6d44: Internal refactor: deduplicated REST error-response handling (`AcfController`, part of `ComposerController`), the filesystem bootstrap snippets shared by `ApiDirectory`/`AppsDirectory`/`LoopressEnvironment`, `composer.lock`/JSON-output parsing in `ComposerService`, and the "exactly one active provider" arbitration duplicated identically across the SEO/Snippets/Forms services. No behavior change.

## 2026.9.0

### Minor Changes

- e505f00: Add single-page app hosting (Loopress Full only). A built SPA bundle uploaded over the REST API lands in `wp-content/loopress/apps/<name>/`: assets are PUT one at a time (per-file size cap, only changed files sent), then one POST `/commit` flips the `loopress_apps` option so the front end serves the new build atomically. The `[loopress_app name="..."]` shortcode enqueues the build's content-hashed entry files and prints the mount point the SPA attaches to. Files from the immediately previous build are kept one generation so an in-flight visitor does not 404 on a lazy chunk. Hash routing only; static assets only (`.php` and other server-executable extensions are rejected). A read-only "Apps" tab in the plugin admin lists what has been deployed.
- d213206: Add Composer-backed plugin/theme installs (Loopress Full only). `POST /loopress/v1/composer/sync` takes `{ intent, lock, force }`, renders a plugin-owned `composer.json` from the intent (libraries + WPackagist plugins/themes), runs Composer against the WPackagist repository, and returns the effective `composer.json`, `composer.lock`, and the list of removed packages. It returns 422 (`unmanaged_plugins_present`) when the intent references a plugin/theme folder installed by hand, unless `force` is set. `LoopressEnvironment` scaffolds and migrates the site `composer.json` with the WPackagist repository, `composer/installers`, and the installer-paths that place plugins/themes under `wp-content/`.

### Patch Changes

- eb79278: Fixed `wp-content/loopress/vendor/` (the site-wide Composer dependencies managed by the Dependencies feature) being fully reachable over HTTP: unlike the plugin's own bundled `vendor/`, it had no `.htaccess` or anti-listing `index.php` at all, exposing `vendor/composer/installed.json` (the full dependency tree and exact versions) to anyone who requested it. It now gets the same deny-all `.htaccess` written on first use. Since `.htaccess` only works where the webserver actually reads it (nginx ignores it outright, and some Apache hosts disable `AllowOverride`), the Composer diagnostics panel now also makes a live HTTP check against that file and surfaces a `vendor_publicly_accessible` warning if it's still reachable.

## 2026.8.1

### Patch Changes

- b48b4b5: `api/` route files no longer need their class name to match a formula derived from the filename (kebab-case filename -> PascalCase class): the class is now discovered by reading the file itself (PHP's own tokenizer, never executed to find out), so it can be named anything. **Internal, breaking**: this replaces the old naming convention entirely, no transition period.

  `lps api push` now also rejects a file immediately (before anything is written) if it declares zero or more than one class, or if its class name collides with WordPress core, another active plugin, or another `api/` file already on the site, instead of only failing silently at the next site boot. A file that still fails to load at boot (a stale collision from a plugin activated later, for instance) now shows a warning in the plugin's **API Routes** admin tab, with the actual reason, clearing itself automatically once the file loads clean again.

- 8e43b47: Admin page styles are now enqueued (`wp_add_inline_style`) instead of echoed as raw `<style>` tags, and the Loopress top-level menu item moved from position 6 to 100 so it stops competing with WordPress core's own menu hierarchy. Both were flagged by the wordpress.org plugin review.

## 2026.8.0

### Minor Changes

- 182ae2a: `api/` route files: the anti-listing `index.php` is now recreated on every boot if missing, not only when `lps api push` happens to write a file, so a Git-based deploy that never goes through `lps api push` still gets it. Also logs (without blocking the route) when a file is missing its ABSPATH guard, which is expected for any file deployed outside `lps api push` since the guard is only ever injected at push time and stripped again on pull.
- 182ae2a: `api/` route files can now use a bracketed segment, `[order_id]`, anywhere in their path (e.g. `api/invoice-pdf/[order_id].php`, `api/orders/[order_id]/items/[item_id].php`) to capture a dynamic value into `$request->get_param(...)`, the same convention as Astro/Next.js dynamic routes, without a catch-all segment. The segment name must start with a letter or underscore (it becomes a PHP identifier internally). The generated class name PascalCases each path segment and joins them with `_` (`InvoicePdf_OrderId`, not `InvoicePdfOrderId`), so two differently nested files can never collide on the same class name.

  `lps api push`/`pull`/`list` now support route files nested in subdirectories, needed for the above. **Internal, breaking**: the upload endpoint (`PUT loopress/v1/api-files`) now takes `filename` as a body field instead of a URL path segment (avoids depending on how a given host handles a percent-encoded slash in a URL), so the CLI and the WordPress plugin must be upgraded together, an old CLI against a new plugin (or the reverse) will fail to push.

- 182ae2a: New `wp-content/loopress/lib/` directory, autoloaded under the `LoopressLib\` namespace (via the same Composer setup as `wp-content/loopress/vendor/`), for code shared between `api/` route files, permission checks and formatters reused across several files, without turning that shared code into a route itself. Existing sites get the new autoload entry migrated into `composer.json` automatically, with a `dump-autoload` to make it take effect immediately rather than only on the next unrelated Composer operation.
- 182ae2a: `api/` route files can now declare `#[Permission]` on a verb method or on the class, for per-verb authorization (a public `get()` next to an admin-only `post()`, for example) instead of one `permission()` covering every verb. Resolution order: attribute on the verb, attribute on the class, the file's `permission()` method, the closed `manage_options` default. `#[Permission(callback: ...)]` can point to a shared static method, reusable across several route files, with the same fail-closed behavior on a throw as `permission()`. Combining more than one of `public`, `capability`, or `callback` on the same attribute is rejected (the route fails to register, logged, rather than silently picking one).
- 67a932e: `api/` route files: `permission()` is now called directly by WordPress as the route's `permission_callback` (`permission(WP_REST_Request $request): bool`), instead of being called at registration to produce a callable. **Breaking**: the old `permission(): callable { return fn(): bool => ...; }` form no longer works, update any custom route that overrides `permission()`. A throw inside `permission()` now fails closed (denies that request) instead of skipping the whole route file at boot.

  Also logs when an `api/` file has no public HTTP verb method (`get`/`post`/`put`/`patch`/`delete`), previously silent and indistinguishable from a route that intentionally has none yet.

- 182ae2a: `lps api push`'s server-side PHP syntax check now distinguishes "verified, no error" from "couldn't verify here" (`exec()` disabled, common on managed hosts, or another local condition preventing the check from running), instead of treating both as silent success. The CLI now reports when the check was skipped for the second case instead of staying indistinguishable from a fully verified push.

## 2026.7.16

### Patch Changes

- af9c109: Bug fixes from the QA backlog (5th pass), lot 1:

  - SEO sync (`YoastService`/`RankMathService`) no longer writes arbitrary metadata keys from the request body: the write loop is now bounded to the provider's own prefix, symmetrically with the delete loop right below it. Not exploitable beyond the existing `manage_options` trust boundary, but closes a defense-in-depth gap where a bug elsewhere, or a future feature reusing this endpoint, could silently overwrite metadata belonging to another plugin (ACF, FluentCRM, etc.) on a published post or page.
  - `uninstall.php` no longer fatals when `vendor/` is missing (a dev checkout symlinked into `wp-content/plugins/` without `composer install`). The cleanup was already best-effort, it's now skipped gracefully instead of fataling.
  - Corrected an outdated claim that ACF options pages require ACF PRO, in both a code comment and the error message shown when an object type isn't registered. Confirmed working with Secure Custom Fields (the free fork recommended by WordPress.org) during the 5th QA pass; the error message now points at the real fix (`acf_add_options_page()`) instead of a PRO requirement.

## 2026.7.15

### Patch Changes

- 6dac6c3: Fixed a fatal error on every Loopress Light install (`Class "DI\ContainerBuilder" not found`): the Light build shipped an empty Composer `require`, but shared code (`ContainerFactory`, `WpHttpClient`) depends on `php-di/php-di`, `nyholm/psr7`, and `psr/http-client`. The Light build now keeps those, and only excludes the genuinely Full-only packages (`composer/composer`, `sentry/sentry`).
- 6dac6c3: `LOOPRESS_VERSION` is now read from the plugin's own `Version:` header via `get_file_data()` instead of a hardcoded literal, removing a second copy that `scripts/sync-version.js` had to keep in sync and could drift from the header.

## 2026.7.14

### Patch Changes

- dd36268: `LOOPRESS_VERSION` is now read from the plugin's own `Version:` header via `get_file_data()` instead of a hardcoded literal, removing a second copy that `scripts/sync-version.js` had to keep in sync and could drift from the header.

## 2026.7.13

### Patch Changes

- fae069f: Fixed errors reported by the WordPress Plugin Check tool: escaped the exception message in `WpHttpClient::sendRequest()`, and bumped the readme's "Requires at least" header to 6.2 so the RankMath redirects queries can keep using the `%i` prepare placeholder.

## 2026.7.12

### Patch Changes

- 7e28650: `api/` route files can now `use` packages installed via the Composer feature (`wp-content/loopress/vendor/`) directly, without a manual `require_once` of the autoloader. Previously this only happened to work by coincidence, as a side effect of the unrelated Dependencies feature loading it first for its own diagnostics; `RouteLoader` now loads it explicitly and independently, and a broken user autoloader is caught and logged instead of breaking every `api/` route.
- 827af5b: The REST namespace `api/` route files register under (`loopress-api/v1` by default, e.g. `hello.php` becomes `loopress-api/v1/hello`) is now configurable from the plugin's Settings tab instead of hardcoded. Existing sites keep the same default namespace and routes; only sites that explicitly set a custom value change behavior.
- 5658d6c: Fix three bugs found during manual QA. Pushing a snippet with a location unsupported by the active provider (WPCode) used to create the snippet anyway with the location silently defaulted, while still reporting failure to the CLI; since the CLI never learned the resulting id, retrying the push (the natural reaction to a reported failure) created another duplicate snippet each time. `WPCodeSnippetProvider` now validates the location before any write, so an invalid location is rejected with nothing created. A pushed `api/` route file with a real PHP parse error was accepted and listed as present by `lps api push`/`list`, while the route silently 404d at request time; `ApiFilesController::push_file()` now runs a real PHP syntax check before writing, rejecting with a clear 400. SEO endpoints (`lps seo`) returned a generic 500 for client-actionable conditions (multiple SEO plugins active, redirects unsupported by the active plugin) instead of the 409/400 used by the equivalent snippets/forms guards; dedicated exceptions now map these correctly, and `get_settings()`/`update_settings()` (which had no error handling at all before this) are covered too.

  Also fixes `lps composer init`'s generated scaffold, which required `composer/installers` without allow-listing it, so Composer 2.2+'s non-interactive plugin-trust gate blocked every real `composer push` through it. Error messages surfaced from a WordPress REST failure now include the server's full detail (e.g. the actual Composer trace) instead of just a generic summary, making failures like this one diagnosable from the CLI's own output.

## 2026.7.11

### Patch Changes

- 2b6420c: Adds custom API routes: a versioned `api/` folder (`lps api push`/`pull`/`list` on the CLI) lets a project expose its own WP REST endpoints without hand-writing a plugin, deployed straight to `wp-content/loopress/api/` on Loopress Full and registered under `loopress-api/v1/<filename>`. One file, one class, one method per HTTP verb (`get`/`post`/`put`/`patch`/`delete`), resolved by filename convention (kebab-case -> PascalCase). Defaults to `manage_options` + Application Password auth like every other sync route, with explicit per-file overrides for `permission()` (e.g. an anonymous headless form endpoint) and `headers()` (CORS, including the OPTIONS preflight). Filenames are allowlisted against path traversal, deployed files get an auto-injected `ABSPATH` guard against direct HTTP access, and a bad file (parse error, class collision, throwing `permission()`/`headers()`) is skipped and logged rather than fataling `rest_api_init` or breaking other routes. Full only, like snippet sync: Light stays ACF+SEO only.
- 063616e: Loopress Full's Sentry error reporting is now opt-in. Until an admin decides either way, a banner ("Send crash reports to Loopress?") shows on every tab of the admin page with Allow/Deny buttons; once decided, a switch in the new Settings tab reflects and lets you change the choice. The Sentry PHP SDK's global handlers don't install at all until consent is given. Backed by `GET`/`PUT loopress/v1/sentry/consent`, storing the choice in a WordPress option. A new "Reset all settings to default" button (`DELETE loopress/v1/settings`, global to all Loopress settings, not just Sentry) clears it and brings the banner back. Existing installs upgrading into this send nothing until an admin opts in.
- 063616e: Loopress Full now initializes the Sentry PHP SDK on boot, reporting PHP errors and exceptions from the plugin's own code so they can be triaged across every install. Filtered via a `before_send` callback that only keeps events whose stack trace passes through this plugin's own files, so a site's Sentry project never fills up with errors from its theme or other plugins. Loopress Light doesn't have this: `src/Sentry/` is stripped at build time like the other Full-only features. Currently a scaffold pending the real Sentry project DSN, an unset DSN is a documented no-op for the SDK, so this ships inert until then.
- f542f91: Code snippet sync (Code Snippets, WPCode) moved from Loopress Light to Loopress Full, alongside Composer dependency management. wordpress.org's final decision on the appeal rejected Loopress Light's snippet sync REST endpoints as a remote arbitrary-code-deployment mechanism, regardless of the authentication and capability checks in front of them. Loopress Light now syncs only ACF field groups and SEO settings (Yoast, RankMath); `lps snippet pull`/`push` and the snippet migration UI require Loopress Full. REST routes are unchanged (`loopress/v1/snippets*`), so existing CLI versions keep working against Loopress Full.
- 9383f6e: Adds a WordPress form-sync feature: `lps form list/pull/push` on the CLI, backed by new REST routes under `loopress/v1/forms` on Loopress Full (Light stays ACF+SEO only). The plugin side introduces a generic `FormProvider` abstraction, mirroring the existing snippet sync (Code Snippets/WPCode), with WPForms as the first supported plugin; more WordPress form plugins can be added as additional providers later. Forms are addressed by numeric id (no ACF-style stable key), pulled/pushed as one `<id>-<slug>.json` file per form, with orphan cleanup on pull and the same PUT-then-404-fallback-to-create dance as `lps snippet push`.

## 2026.7.10

### Patch Changes

- 512e72b: Loopress Full now checks GitHub for newer releases and shows an admin notice ("Loopress Full X is available, you are running Y") with a link to the release when one exists. Read-only for now: no download or install, you still update manually via loopress.dev, same as before. Backed by a new `GET loopress/v1/update` endpoint. Loopress Light doesn't have this: WordPress.org reserves update-checking for its own review-and-update flow, so it stays out of that edition.
- 512e72b: Remove wp-admin's default left padding on the Loopress admin page only (scoped to that page, every other wp-admin screen is unaffected), so the plugin's own page layout controls its own spacing instead of being padded twice.

## 2026.7.9

### Patch Changes

- 6f5712c: Add `lps acf pull`/`lps acf push`/`lps acf list`, which sync ACF (Advanced Custom Fields) field groups, post types, taxonomies, and options pages between the WordPress site and local JSON files, the same git-based workflow already available for snippets and Composer dependencies.

  Backed by new `loopress/v1/acf/*` endpoints on the WordPress plugin. Requires ACF to be installed and active; options pages additionally require ACF PRO.

- 6c557ec: Add `lps composer init`, which scaffolds a composer.json wired to WPackagist (repository, `composer/installers`, installer-paths) so WordPress.org plugins and themes can be added and installed through Composer instead of the native plugin API.

  `lps composer pull` now also pulls `composer.json` (previously only `composer.lock`), backed by a new `GET loopress/v1/composer/json` endpoint on the WordPress plugin, so local composer.json stays in sync with packages added or removed through the Loopress admin page.

## 2026.7.8

### Patch Changes

- 3296877: Loopress Light now links to the full documentation (https://docs.loopress.dev/wordpress-plugin/) instead of the bare loopress.dev when mentioning Loopress Full, in both the readme (description and FAQ) and a new note on the plugin's own settings page, and states explicitly that Loopress Full is free. Also fixed ambiguous wording that read as "not distributed from loopress.dev" when the opposite is true.

## 2026.7.7

### Patch Changes

- 3acd857: Fixed a WordPress Plugin Check text domain mismatch on both editions: the source carried `loopress`, a leftover text domain from before the light/full split that matches neither edition's real slug. `scripts/build-flavor.cjs` now rewrites the `Text Domain` header and translation calls to `loopress-light` / `loopress-full` per edition at build time. Also realigned both `readme.txt` changelogs with `CHANGELOG.md`, the source of truth: they had drifted with fabricated `2026.8.0` and `2026.6.0` entries that don't exist in the real release history.

## 2026.7.6

### Patch Changes

- 31a82f6: The WordPress plugin now builds two editions from the same codebase: Loopress Light (`loopress-light.zip`, wordpress.org) keeps snippet synchronization (Code Snippets / WPCode); Loopress Full (`loopress-full.zip`, loopress.dev only) adds Composer dependency management (install, remove, audit, diagnostics, CLI sync) on top. Loopress Light contains no Composer code, even inactive; Loopress Full fully replaces Loopress Light on activation, both editions never run side by side. REST routes are unchanged (`loopress/v1/snippets*` and `loopress/v1/composer*`, the latter only present in Loopress Full), so existing CLI versions keep working.

## 2026.7.5

### Patch Changes

- 887b59f: Fixed all errors reported by the WordPress Plugin Check tool: escaped dynamic exception messages across the Composer and snippet provider services, added the missing `ABSPATH` direct-access guard in `loopress.php`, removed the tracked `assets/.gitkeep` hidden file (the `prebuild` script now creates the directory itself), and bumped the readme's "Tested up to" header to 7.0.

## 2026.7.4

### Patch Changes

- a85959e: Fix two bugs in the Code Snippets provider: `deleteSnippet()` was missing the leading slash required by `WP_REST_Server::dispatch()`, so `DELETE /wp-json/loopress/v1/snippets/{id}` always failed with "Snippet not found" instead of deleting anything. Separately, `getSnippets()`/`getSnippet()` returned trashed snippets indistinguishably from active ones (Code Snippets' own REST API doesn't filter them out), causing `lps snippet pull` to re-import a snippet the user had just deleted from wp-admin.

## 2026.7.3

### Patch Changes

- 9a8f6b5: Removed `PluginService`, `PluginController`, and the `loopress/v1/plugins*` REST routes. Plugin management now relies entirely on WordPress core's native `wp/v2/plugins` REST API, which the Loopress CLI calls directly.

## 2026.7.2

### Patch Changes

- 3f04ab4: Replace md5 hash function by native hash function with sha256
- 13c5fb9: Add tab on the UI and diagnostics panel
- 1dc1228: Unify snippet route

## 2026.7.1

### Patch Changes

- 6122ddc: Align better sidecar file with WPCode api

## 2026.7.0

### Minor Changes

- 25ece79: 1st release of the plugin containing basic UI fordependencies installation. It also contains endpoints to let the CLI interact with Wordpress
