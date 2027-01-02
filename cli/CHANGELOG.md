# @loopress/cli

## 0.42.1

### Patch Changes

- 9505ae5: `lps acf pull` now changes only what changed on the site in a hand-written ACF file. One renamed label no longer rewrites the whole field group with every default ACF stores.
- d9f0514: `lps acf pull` keeps the layouts of a flexible content field as a list when your file writes them as a list. A change on the site used to turn the list into an object with `"0"`, `"1"` keys.
- fb39554: `lps diff` reports an app whose files on the site are not those of its build, edited on the server or left by an interrupted push, with `intact: false`. It used to answer "in sync" while `lps app push --dry-run` had files to upload.
- e3c6539: `lps app pull` writes the `entry` of an app into its `loopress.app.json` when the build's `index.html` does not give the same one. It used to drop an explicit `entry`, so on another machine `lps diff` showed drift right after the pull and the next push failed, or changed the files the page loads.
- 2c2c828: `lps app pull` removes from the build folder (`dist/`) the files the site's build no longer has, and lists them. They used to stay next to the pulled ones, so `lps diff` showed drift right after the pull, and the next push without a build step shipped a mix of two builds.
- 0f43d7c: `lps cpt pull`, `lps taxonomy pull`, `lps meta pull` and `lps role pull` no longer rewrite a file that already says what the site says: a hand-written layout or key order stays as it is, so Git shows no diff.
- 8d416a6: `lps push --dry-run` no longer says that every resource would push when the site already holds everything: a step with nothing to write says "nothing to push", and the summary says everything is in sync, or names the steps that would write.
- 0f90cf5: `lps theme style pull` now keeps the parts of a Global Styles file that did not change as you wrote them: changing one color on the site no longer expands every `var:preset|...` reference of the file.
- 24631c9: `lps pull` no longer rewrites a menu file that `lps diff` reads as in sync, such as one that still holds an old `"warnings"` key or a hand-written custom item.
- 1b8ae2b: `lps pull` no longer rewrites an option file that says `"autoload": "auto"` with the autoload WordPress chose: like `lps diff`, it reads that choice as no change.
- 4056ef7: `lps push` now says "Nothing to push, everything is in sync." when the pinned plugins are already installed as `loopress.json` asks and no other step had anything to write.
- 344d652: The CLI now sends at most six requests at once to one site. Before, a command handling several resource types, such as `lps diff`, could send more.

## 0.42.0

### Minor Changes

- dac5c36: `lps theme child push` no longer deletes or overwrites what was changed on the server. When a file of the child theme was added, edited or deleted there since the last push, it stops before writing and names each file. `--overwrite` goes on, after saving the added and edited files in the snapshot, so `lps theme child rollback` puts them back. The dry run, `lps theme child diff` and `lps diff` show these files. The MCP tool `theme_child_push` takes `overwrite` too. Needs the matching Loopress Full: with an older one, the CLI warns that it cannot check.
- 257c4ce: On a classic theme, `lps push` now refuses files in `theme/templates`, `theme/parts`, `theme/css` or `theme/blocks` before writing anything, instead of failing midway and leaving the resources after them unpushed, and `--skip-unsupported` pushes and compares everything else. Global Styles now follow one rule in every command: only a block theme has them, so `lps theme style push` and `lps theme style pull` also refuse a classic theme with a `theme.json` (Kadence and Hello Elementor for example), as `lps diff` already did.
- 48d9070: `--json` now carries the warnings a command prints in the terminal, and the reason each item of a push failed, in a `warnings` array next to the result or the error. A command that returns a list prints them on stderr instead. The MCP server passes them to the agent, in the dry run too.
- 8188f15: New `lps logs` command and `logs` MCP tool: read the end of the site's PHP log, filtered with `--since` (a duration, a date or the last push) and `--grep`. It needs Loopress Full and an up to date plugin.
- 925e38c: New `lps measure <route>` command and `measure` MCP tool: time a REST route now, with its status, number of SQL queries, median and slowest time, and the time and queries of each piece of code Loopress runs. Run it before and after a fix to check that it worked. It only sends `GET` requests, follows no redirect, and needs no Loopress account.
- 9e9e220: New `lps performance` command (alias `lps perf`) and `performance` MCP tool: the costliest endpoints, Loopress code with its file and line in your project, repeated SQL queries, outgoing calls and errors, filtered with `--since` and `--endpoint`. It needs Loopress Full and an up to date plugin.
- 148e637: `lps page rollback` gives back a page that `lps page push --overwrite` took over: its status, title, content and template, no longer managed by Loopress. The push and its dry run now name each takeover and what it changes, such as "take over contact (published, will become draft)". A page edited on the site while the push runs is no longer overwritten without `--overwrite`. Taking over a page needs the Loopress plugin of the same release: on an older one the push refuses it.
- 0100c68: The CLI reads PHP files with a real parser. `lps hook push --dry-run` no longer misses a security hook grouped after another attribute (`#[Other(['x']), Filter('user_has_cap')]`), and the warning about a hook attribute that is not imported finds it there too. `lps eject` accepts hook attributes that are grouped, split over several lines, or on the same line as their method, and follows `use ... as` aliases. A route or hook file the parser cannot read never blocks a push: `lps validate` and `lps push` warn, and the site checks it.
- eedb06e: `lps project config` now asks for the site URL first and reads the rest from the site: the project name defaults to the site title, the environment type is the one the site reports, and the environment is named after it. Running it again on the same URL renews the credentials and keeps the environment's name. When neither edition is active, it offers Loopress Full, Loopress Light or no install.
- 83d1bd3: `lps theme child rollback` now works when a PHP fatal error in the child theme's `functions.php` answers 500 on the whole site. `lps doctor` reports a 500 as a PHP fatal error, with that rollback as the way out, instead of blaming a security plugin, and names a parent theme that is not installed. Both need the matching plugin, except the message about the 500.
- 5ba359e: A push now saves its rollback snapshot before its first write, then completes it once the push ends. When a push is killed halfway, or the site cannot be read after it, `lps <resource> rollback` puts back the state before that push: it says the push did not finish, shows what differs and asks (`--yes` confirms). A value that is neither the one before the push nor the one it was writing needs an interactive confirmation or `--overwrite` (always `--overwrite` for changed plugins, theme versions and Composer). A push that cannot save this snapshot stops before writing anything, `--overwrite` goes on without it. A rollback cut halfway is finished by running it again, and `lps option push` is no longer refused after a rollback that restored only some of the options.
- dfc9599: A misspelled key is no longer pushed without a word. An unknown key in an option or role file (`readonyl`, `capabilites`) is now refused, with the key it was likely meant to be. An unknown argument of a post type or taxonomy, and a form key close to `fields` or `settings`, are warned about and still pushed. `lps validate` and the push, dry run included, say it.
- f247dad: `lps validate` warns about a `#[Filter]` method that returns nothing, which makes WordPress lose the value it filters (`lps hook push` warns too), and about a REST route method that does not say who can call it, which only administrators can.

### Patch Changes

- 2497acb: A deployment record now carries the Git state from before the push. Pushing a new snippet from a clean clone writes its id in the project, which was recorded as "uncommitted changes".
- 274971c: `lps diff` and every `lps <resource> diff` exit `2` when they could not compare at all, for example because `loopress.json` is not valid JSON. They exited `1`, which a CI drift job reads as drift.
- 313ab2a: `lps eject` now includes the `lib/` classes when `rootDir` is an absolute path.
- 313ab2a: When a hook uses an attribute argument Loopress does not know, the message of `lps eject` names the attribute as it is written in the file: `#[Action]` instead of `#[action]`.
- 2723ce8: An empty sidebar WordPress removes from `sidebars_widgets` on its own (opening Appearance > Widgets is enough) no longer reads as a change: `lps diff` stays in sync, `lps option pull` leaves the file as it is and the next push is not refused.
- bd70d86: Braces now work in `environments.<name>.exclude` globs: `hooks/{a,b}.php` excludes both files. It was read literally, matched nothing, and the files reached the environment. Brackets stay literal, so `routes/[order_id].php` means that file.
- 274971c: `lps hook push` and `lps validate` warn about a hook file that uses `#[Action]`, `#[Filter]` or `#[Cron]` without importing it. Without the `use Loopress\Hooks\Attribute\Action;` line, PHP ignores the attribute, and the hook was pushed without ever running.
- 5959c6b: An agent can now confirm a push that uninstalls: `push`, `plugin_push`, `composer_push`, `theme_push` and `theme_version_push` no longer fail with "Re-run with --yes". The dry run of `lps plugin push`, `lps composer push` and `lps theme version push`, alone or inside `lps push` and `lps theme push`, now warns with the name of each plugin or theme it would uninstall and of each PHP library dropped from `composer.json` (the dependencies Composer removes with it are not named), and the MCP server asks the agent to get your agreement before it confirms.
- 4d68667: The MCP server tells the agent more, and refuses what it cannot read. A dry run names the environment and its URL. An input the tool does not have (`environment` instead of `env`) is refused instead of ignored, and so is a value starting with `-`. A push confirmed with `overwrite` is refused when an item listed as changed was edited again on the site between the dry run and the check made just before the push (with a CLI of the same version, and not for the child theme, Composer, plugin and theme version pushes, nor for the files a hook or route push deletes). A confirmation is also refused when the environment points at another URL since the dry run. `diff` fails when it could not read the site, instead of answering "no drift". `push` and `diff` accept `app`, and `diff` accepts `block`.
  
  In the CLI, `lps push` names the steps already pushed when it stops partway, `lps app push --dry-run --json` lists what each app would become, the dry run of `lps option rm --json` says whether the option is deleted on the site, and the `--json` of a usage error no longer holds the whole command manifest.
- f465700: `lps push` and `lps menu push` no longer refuse `menu-locations.json` as changed outside Loopress when a hook or a theme registered a new menu location since the last push.
- edb2ac5: On a theme with no menu location, `lps pull` no longer deletes `menus/menu-locations.json`, and `lps push` no longer announces or sends a locations file that has nothing for the active theme.
- f386616: `lps validate` and `lps menu push` refuse a menu `slug` WordPress would store differently (`Up-Case` becomes `up-case`) and name the one to write. Before, the push passed and the next pull wrote a second file for the same menu.
- 274971c: When a site lacks the plugin a resource needs (ACF, a forms or snippets plugin), the message gives the commands to type: `lps plugin add <slug>`, then `lps plugin push`. The JSON it gave before was refused.
- 8fa0ec6: `lps option push` and `lps option rollback` no longer copy the Additional CSS post id (`custom_css_post_id`) from `theme_mods_*` to a site: on a site where that id is a page, WordPress printed the page as CSS and overwrote it on the next save of Additional CSS. Pulled files leave the id out, and `lps option diff` ignores it in older files.
- a922e9d: After `lps option rollback`, a push that changes another option is no longer refused as a change made outside Loopress, from a fresh checkout or CI included.
- a75fc38: `lps page diff` shows a `post_content` written on a managed page outside Loopress, and `lps page push` stops before blanking it unless you pass `--overwrite`. `lps page rollback` puts it back. Needs the Loopress plugin of the same release.
- dfb2214: `option pull`, `diff` and `push` name a tracked option the site refuses to hand out, such as one holding a PayPal or Stripe key, and go on with the other options.
- 2bbf853: `lps project link` sends the type of each environment, so an environment with a free name such as `live` is no longer refused by Loopress. When a project or an environment cannot be linked, the others are still tried and the command now fails instead of reporting a success, also when the link is started by `lps project config`.
- 15deb15: `lps acf push`, `lps cpt push`, `lps taxonomy push`, `lps meta push`, `lps role push` and `lps pattern push` no longer overwrite an item edited on the site while the push runs: that item fails with "changed while this push ran", the others are written. `--overwrite` writes it anyway, as for options, menus and forms.
- a75fc38: A push stops when it would bring back something deleted on the site outside Loopress since the last pull or push, and names it `(deleted on the site)`. `--overwrite` puts it back, except a page in the trash, to restore in wp-admin first. What `lps <resource> rm`, a pruning push or a rollback deleted from the same machine does not stop the next push.
- cc703b5: A push now names what it leaves on the site because its file was deleted (post types, taxonomies, post meta, roles, patterns, pages, blocks, forms, menus and ACF objects), and `lps diff` still compares a resource whose last file was removed. `lps push` in a folder with nothing to push says so, and `rm --dry-run` fails on an item the site does not hold, like the real run.
- bd70d86: `lps validate` now refuses a hook file named `index.php` (`hooks/index.php`, `hooks/content/index.php`), as the site already did on push. It says why: WordPress keeps `index.php` as the directory guard and would never load the hook.
- 0133415: `rollback` from another machine or a fresh checkout no longer restores an older snapshot when the last push could not be stored on the site (too large, or a failed upload), which undid several pushes instead of one. It now refuses and says why, `rollback --list` warns, and `--to <id>` still works.
- 1c9a8db: Snippets reach the site as the files say. A snippet or block file that is not UTF-8 is refused by `push`, `diff` and `validate` instead of being changed on the way. A CSS snippet without a `location` goes to `frontend` on a site with Code Snippets, which refused the old default (this needs the matching Loopress Full). A snippet the site refuses to activate now fails the push, with the reason, instead of being reported as pushed. An edit to an active Code Snippets snippet that declares a function no longer turns it off. A push writes the `.json` files as a pull does, so the next pull does not rewrite them (unless the snippet plugin ignores a value, like `insertMethod: "shortcode"` with Code Snippets), and a pull keeps their `$schema`.
- 2b38d33: `lps plugin status --json` and `lps theme status --json` now print the whole report when something differs (what is missing, at another version, inactive, installed outside Loopress or dropped from `loopress.json`), still with exit code 1. They printed a bare `EEXIT: 1` error, so a script or an AI agent could not tell what had changed.
- bdc7ad6: `lps diff` and `lps theme child diff` now compare the theme CSS with the site, under the `css` name: a stylesheet that differs is reported as drift instead of "Everything is in sync.".
- 274971c: `lps theme style push --dry-run` no longer says "created" on a site whose Global Styles were never customized: it prints what the push does, `unchanged` or `changed`.
- 274971c: `lps validate` reports a post type, taxonomy or role file named after a slug WordPress reserves (`cpt/page.json`, `taxonomies/category.json`, any `wp_` name). Before, only the push failed, after the files before it were already on the site.
- 274971c: `lps validate` warns about a key of `loopress.json` that Loopress does not know, such as `hooksDir` instead of `hookDir`. Every command ignores it.

## 0.41.1

### Patch Changes

- 64e5358: `lps hook push` and `lps route push` no longer say "nothing was changed" when the batch fails with a server error, a timeout or a cut connection: the site may have applied it before failing, so the message says so and points to `lps hook diff` (or `lps route diff`). A refusal from the site (4xx) still says nothing was changed.
- bf995fa: Pressing Ctrl+C at a prompt now prints `Aborted.` and exits with code 130, instead of `ExitPromptError: User force closed the prompt with SIGINT` and exit 1. A cancel is no longer sent as a crash report.
- bf995fa: The `lps dev --help` example now uses `--only=snippet,route` instead of the old `api` name, which printed a deprecation warning when copied.
- 7f1a276: `lps diff` no longer says "in sync" when a local file could not be read (not valid UTF-8, broken JSON): the resource is reported as not compared, naming the file, and the command exits `2`.
- 7301bb7: `lps doctor` no longer fails on a site that runs WordPress older than 7.0: it reported the REST API as unreachable and skipped every other check.
- 7301bb7: `lps doctor` says that a multisite network is not supported, and why.
- 9aa31a3: An error message never repeats the site's Application Password: when a site quotes the request's own headers in its answer, the credentials show as `[REDACTED]`.
- 1582e99: `lps form push` no longer overwrites a form edited on the site while the push runs. Each form is compared, right before its write, with the form the push read when it started and saved for `lps form rollback`: one that changed in between fails with "changed while this push ran" and is not written, the others are. Before, an edit landing after the push started was taken as the new base and overwritten, and no rollback snapshot held it. `--overwrite` skips the comparison.
- bf995fa: A custom menu item written with `"object": "custom"`, or without `objectSlug`, no longer shows as drift in `lps diff` after a push, and `lps menu push` no longer writes that menu again every time: a custom item has no target, so both fields read as null, as the site stores them.
- 1582e99: `lps menu push` no longer overwrites a menu edited on the site while the push runs. Each menu is compared, right before its write, with the menu the push read when it started and saved for `lps menu rollback`: one that changed in between fails with "changed while this push ran" and is not written, the others are. Before, an edit landing after the push started was taken as the new base and overwritten, and no rollback snapshot held it. `--overwrite` skips the comparison.
- 7301bb7: A tracked option no longer shows as changed on every diff, and is no longer pushed again every time, when the file says `"autoload": "on"` and the site stores `yes` (WordPress before 6.6), or the other way round.
- 1582e99: `lps option push` no longer overwrites an option edited on the site while the push runs. Each option is compared, right before its write, with the value the push read when it started and saved for `lps option rollback`: one that changed in between fails with "changed while this push ran" and is not written, the others are. Before, an edit landing after the push started was taken as the new base and overwritten, and no rollback snapshot held it. `--overwrite` skips the comparison.
- 7301bb7: `lps option rollback` no longer reports an outside change for an option whose local file is gone. It also puts back an option that declares `refs` (such as `page_on_front`) as the ID of its page, no longer as the page's path.
- c7b7abb: Security: `pull` and `rollback` now refuse a file name sent by the site that leaves the directory they write to. A compromised site could use one to read a JSON file or write a file elsewhere on your machine.
- 7301bb7: `lps pull` and `lps composer pull` no longer fail with "composer.json not found" on a site with `DISALLOW_FILE_MODS`: such a site has no Composer dependencies to pull.
- bf995fa: `lps hook push` and `lps route push` no longer silently prune a file that was added or edited on the site since this machine last pulled or pushed, such as a teammate's push from a branch you have not merged yet. The push names it, like an edited file, then asks for confirmation in a terminal and refuses in a non-interactive shell; `--overwrite` prunes it without asking. A file added or edited on the site while the push runs is no longer recorded as part of that push, so its rollback reports it as an outside change instead of deleting or reverting it as its own.
- 64e5358: A push whose writes landed but whose read of the site right after them failed once (a cut connection, a broken answer) now reads the site again before giving up. Before, it kept no rollback point and no baseline: `lps <resource> rollback` could not undo it, and the next push called its own writes a change made outside Loopress.
- 64e5358: `lps hook push`, `lps route push` and `lps form push` now refuse a file that is not valid UTF-8 (a latin1 `é`, for example), naming it. Before, each invalid byte was replaced with `�` in what reached the site, and `lps diff` still reported the files in sync. For hooks and routes, the push stops before it writes or prunes anything, so the file's copy on the site is kept.
- 7301bb7: Clearer errors when the REST API does not answer: Plain permalinks, HTTP authentication in front of the site and a plugin that is not active are named, instead of a missing plugin, wrong credentials or a JSON parse error.
- 0036f46: A first push can be rolled back from another machine, and is protected there. The snapshot kept on the site of a push that started from nothing could not be read: from CI, a fresh checkout or a teammate's machine, `lps <resource> rollback` said there was no snapshot, and the next push overwrote an edit made on the site without a warning.
- 7301bb7: `lps smoke` asks for uncached pages, so a page cache no longer hides an error in the code just pushed.
- 9aa31a3: Interrupting `lps project config` while it creates the temporary admin account that installs Loopress Full now removes that account before exiting. It used to stay on the site if Ctrl+C came before the site had answered.
- 7301bb7: `lps project config` opens the right wp-admin when WordPress lives in its own directory (`https://example.com` served from `https://example.com/wp`), for the browser authorization and the Loopress Full install.
- 64e5358: A site that answers a request with `200` and a WordPress error in the body (a security or cache plugin standing in front of the REST API) now fails that item with the error's message. Before, the CLI took the error as the answer: a push said "pushed" for a write the site never made, and a new snippet's files were renamed to `NaN-.php`.

## 0.41.0

### Minor Changes

- dcd58d5: `lps push` now pushes single-page apps too, as `lps app push` does (the app's build runs first), right before pages. `lps diff` compares them with the `dist/` on disk, and `lps validate` checks their `loopress.app.json`. The id is `app`: `lps push --skip app` leaves them out, for a CI that builds elsewhere or has no dependencies installed.
- fa6f782: The CLI now requires Node.js 22.24 or later (24.24+, or 26.15+), the minimum its prompt and task-list dependencies ask for.
- 2aa2a51: `lps block pull` and `lps app pull` now plan before they write, like every other pull. A local block or app is removed only when the site held it at the last pull or push from this machine and no longer does: one created locally and never pushed is kept and listed as not on the site yet. An orphan folder with uncommitted changes in any of its files is kept with its own line instead of refusing the pull (`--overwrite` removes it). `lps app pull` downloads only the assets whose content differs from the local file. `lps pull` checks every resource before the first one writes: a refusal in any of them stops the run with nothing written, and an uncommitted orphan of any resource is kept as with its own pull.
- 9c5558c: A pull no longer stops on a local file it would remove because the site no longer has its object when that file holds uncommitted changes (or, outside Git, on any such file): it keeps the file, prints `Kept <file>: uncommitted local changes, run with --overwrite to remove it.`, lists it under `kept` in `--json`, and goes on. `--overwrite` removes it. The aggregate `lps pull`, `lps block pull` and `lps app pull` still refuse it for now. `lps option pull` now removes a tracked option's file only when the site had that option at the last pull, push or `option add` from this machine: an option the site never had is kept and listed as not on the site yet. `lps composer pull`, `lps plugin pull`, `lps theme version pull`, `lps theme style pull` and `lps option pull` now refuse an uncommitted file they would change before writing anything.
- 0660616: Removed `lps promote` and the `promote` MCP tool. It pulled one environment into your working tree and pushed it to another with no commit in between, so what reached the target was what the source held, not what is in Git. Pull, review, commit, then push instead: `lps pull --env staging`, `git add -A`, `git commit`, `lps push --env production`.
- 3001ee7: Deployment records, drift reports and plugin audit reports are now sent only for an environment linked to Loopress (`lps project link`). For any other site nothing leaves, not even its URL, and the CLI prints a one-line hint instead. `lps login` now lists what is sent.
- b627ca0: `api.namespace` in `loopress.json` is now `route.namespace`, like `lps route`. `api.namespace` is still read when `route.namespace` is absent, with a warning, until 1.0. `lps route pull` writes `route.namespace` and drops `api`.

### Patch Changes

- 793d91a: Internal refactor: the command base class keeps only the command lifecycle, its site connection, pull apply, pull baseline and `rm` apply now live in their own modules, with no change to messages, JSON output or exit codes.
- b92026a: Internal refactor: the deployment record of `lps push` and the drift report of `lps diff` now go through one module, with no change to their messages, output or exit codes.
- 89cad9d: Internal: the CLI sources are split into `core/`, `resources/`, `ports/`, `adapters/`, `render/` and `utils/`, with the import rules between them checked by `pnpm lint`. No change in behavior.
- d370717: Internal refactor: every resource's command classes live in `commands/<id>/`, its format, state, validation and rollback in `resources/<id>/`, and the generic code no longer names a resource. No change to messages, JSON output or exit codes.
- 116410b: `lps diff` and `lps validate` now report resources in the order `lps push` acts: Composer, custom post types, taxonomies, post meta, roles, ACF, REST routes, hooks, blocks, forms, patterns, templates, template parts, theme styles, pages, menus, options, then snippets. The sections of `lps diff`, the keys of `resources` in `lps diff --json` and the problems of `lps validate` follow it. Only the order changes: messages, exit codes and keys are the same.
- 0fc56b3: Internal refactor: the directory kind of snippets, hooks, options, apps and theme styles is now named after the resource, with no change to any message, `loopress.json` key, output or exit code.
- 0bf7bab: Internal refactor: templates, parts, theme CSS, plugins, Composer and apps now live with the other resources, every resource is described once, with no change to messages, JSON output or exit codes.
- 975b439: `lps option list` guesses more option sources: it scans every installed plugin, active or not (an active one wins a name both hold), and the site's own code under `wp-content/loopress/` (shown as `wp-content/loopress`), reads names a plugin builds with a dot (LiteSpeed Cache's `'litespeed.' . $name`), learns a prefix held by three quarters of its options even when add-ons share it (EDD's `wpdb_edd_*` tables), and picks the longest matching plugin folder name. A plugin's folder name now counts only when its code holds an option of that group, a `%d` placeholder or an ID variable only fits a number, a few more WordPress core options are recognized, and options whose prefix several plugins merely mention (a deleted plugin's) are left blank instead of attributed to one of them.
- 064db47: Internal: the ACF, form, menu, snippet, post type, taxonomy, post meta, role, pattern, route and hook pulls now compute what they change (files to write and delete, files refused because of uncommitted changes or a missing Git repository) before writing anything, in one place shared by all of them. A previously seen orphan file with uncommitted changes now refuses the pull before the deletion prompt, instead of letting you decline the deletion and finish the pull. A refused pull of these resources no longer writes and then puts back its files: it stops before the first write.
- b201405: `route` and `hook` pushes now write through the shared apply step, with their single batch request as one write of the plan. The files the site already holds are still left out and counted, `--no-prune` and the prune confirmation are unchanged. A batch the site refuses still leaves it untouched and saves no rollback snapshot. The output is the same as before.
- c3db612: `plugin`, `theme version` and `composer` pushes now plan from loopress.json (or composer.json) and write through the shared apply step. Their `--force` refusals (a plugin or theme installed outside Loopress, a downgrade) are decided by the plan before any write, with the same messages. A Composer sync that fails now still saves a rollback snapshot when the site changed.
- e9fe4ee: `form`, `page` and `snippet` pushes now write through the shared apply step. Their refusals (a form the site would strip, a form or snippet id that may come from another site, a snippet moved out of its site location, a same-slug page Loopress did not create) are decided before any write and still accepted with `--overwrite`. A push that fails partway on a write now saves its rollback snapshot and reports what it wrote, what failed and which restore point exists, like the other pushes. A refusal alone gives the same output as before.
- f478569: `acf`, `block`, `cpt`, `menu`, `meta`, `option`, `pattern`, `role`, `taxonomy` and `theme style` pushes now write through one shared apply step. A push that fails partway still saves its rollback snapshot, then says what it wrote, what failed and which restore point exists, in the human output and as `partialPush` in the `--json` error. Nothing else in their messages, output or exit codes changes.
- 4eb70e1: Internal refactor: every push now decides what it creates, changes, leaves unchanged and refuses (changes made on the site outside Loopress) through one plan, with no change to its messages, output or exit codes.
- bb381bd: Internal refactor: ACF, forms, options, dynamic blocks, pages and theme styles are now described once, and their diff, validation and rollback code lives with each resource, with no change to messages, JSON output or exit codes.
- 16c5b8e: Help texts and messages use the project's words: "page" instead of "static page", "Environment by name" for `--env`, "outside change check" instead of "drift check". The CLI reads the new `changedOutside` field of the plugin's push log and falls back to `drift`.
- 549da1a: Internal refactor: menus, snippets, REST routes, hooks, post types, taxonomies, post meta, roles and patterns are now described once, and their diff, validation and rollback code lives with each resource, with no change to messages, JSON output or exit codes.
- 06abd6b: Every `rm` and `rollback` command now decides what it deletes, restores, asks and refuses in one shared plan before it writes anything. Messages, prompts, JSON output and exit codes are unchanged.
- 7a2c4eb: Shorter command descriptions in `lps --help`, and the logo in the help banner now has the colors of the Loopress logo.
- d749ec8: `lps theme child push` now goes through the shared push apply, and lists the templates, parts and CSS files it removes from the child theme before it writes them. `lps theme push` accepts `--overwrite` and passes it to each of its steps, like `lps push`.

## 0.40.0

### Minor Changes

- 5fb42e7: The account token is now read from `LOOPRESS_ACCOUNT_TOKEN`. `LOOPRESS_TOKEN` still works but prints a deprecation warning, and the token saved by `lps login` remains the last fallback.
- a5b22fc: `lps project config` now checks the environment type you chose against what the site reports (`wp_get_environment_type()`) and stops on a mismatch, and `composer push`, `composer rollback` and `content copy` refuse a `local` environment whose site says otherwise. If the site cannot be reached the check is skipped. Plain HTTP is now accepted only for a `local` environment on a local-looking host (`localhost`, loopback and private IPs, single-label names, `.test`, `.local`, `.internal`, `.lan`, `.home.arpa`, `.ddev.site`, `.lndo.site`).
- dac4fd8: A file named after a built-in role (`roles/administrator.json`, `editor`, `author`, `contributor`, `subscriber`) can now hold `{"grant": ["cap_a"]}` to add capabilities to that role, for example those of a custom post type. `lps validate` refuses any other key, and `grant` on a custom role. `lps role list` shows the grants.
- c70130b: `lps hook push` prints the warnings the site returns, and `lps hook push --dry-run` prints them too, for a `#[Filter]` or `#[Action]` on a security hook (`user_has_cap`, `map_meta_cap`, `rest_authentication_errors`, `authenticate`, `determine_current_user`) declared without `onError: 'throw'`. `lps eject` binds a callback declared with `onError: 'throw'` without its `try/catch` wrapper.
- 0232c33: `lps option add` takes several option names in one call. A name that is refused (reserved, unreadable, missing) is reported and does not stop the others, the exit code is non-zero if any failed, and `--json` returns one entry per name (always a list now, a failed name is `{name, error}`). `lps option list --plugin <slug>` keeps only the options whose guessed source is that plugin, so `lps option list --plugin woocommerce --json | jq -r '.[].name'` feeds `lps option add`.
- 32b11d6: New `lps page rm <slug>` (and the `page_rm` MCP tool): shows the page's title and URL, warns when the front page, the posts page or a menu item points at it, saves a snapshot, moves the page to the WordPress trash (never a permanent delete, so its ID, menu items and SEO data come back) and deletes the local file once the site has trashed it. `lps page rollback` takes a removed page out of the trash and rewrites it from the snapshot.
- 2b6a4cc: Outside a Git repository (or without `git`), a pull now refuses to overwrite or delete an existing local file unless you pass `--overwrite`, because nothing can bring it back. It names the files and puts everything back. A pull that only creates files, or rewrites identical content, still goes through, and `--dry-run` lists the files and refuses nothing. Run `git init` to get an undo instead.
- 4012c58: A push no longer rewrites the code the site already holds. `lps hook push` and `lps route push` leave out of their batch the files that match the site (`hooks: 3 unchanged`), `lps theme child push` writes nothing when every template, part and stylesheet matches, `lps app push` neither uploads nor commits a build the site already runs, and `lps composer push` does not run Composer when the site's `composer.json` and `composer.lock` match yours (`--force` still runs it). None of them saves a rollback snapshot when it wrote nothing, so `rollback` still undoes the last real change. On the plugin side, committing the build an app already runs no longer deletes the grace files of the build before it.
- fd08c06: A push no longer rewrites what the site already holds. Options, ACF objects, post types, taxonomies, post meta, roles, patterns, snippets, forms, pages, menus and Global Styles compare each item with the site first (the comparison `lps diff` uses) and skip the unchanged ones, counted in one line (`options: 12 unchanged`). A push that changed nothing saves no rollback snapshot (except `theme child push`, which always saves one), so `rollback` still undoes the last real change, and `lps push` ends with "Nothing to push, everything is in sync." when no step wrote anything.
- b9e7272: Breaking: `api.namespace` refuses WordPress core's namespaces (`wp/*`, `oembed/*`, `wp-site-health/*`) and one another plugin registered on the site, so your routes can no longer replace their endpoints. A site that already uses `wp/...` or `wp-site-health/...` serves its routes under the default `loopress-api/v1` after the upgrade: before upgrading, choose another namespace in `loopress.json`, update the consumers of those routes, and push.
- 467e713: `lps cpt push` and `lps taxonomy push` now warn when a changed `rewrite.slug` makes the old URL prefix return a 404, with one line per lost path (`/books/ will return 404 after this push`) and a link to the new "Redirects after a rename" recipe. It is a warning only, shown on `--dry-run` too, and the paths are listed as `brokenUrls` in the `--json` output.

### Patch Changes

- 8cd1d31: Reads to a WordPress site no longer all start at once: a command that fetches many items (every tracked option, every ACF type, every resource of a diff) now keeps at most 6 requests in flight, so a large project does not flood a live site. Results and reported problems keep their order.
- 5ec8a77: `lps composer push` lists the libraries it will remove from the site, in a dry run too, and asks for confirmation (or `--yes`) before removing any. A `composer.json` with no `require` key while the site has libraries is refused, so a misspelled `require` no longer wipes them all. On a local environment, `require-dev` is now kept as `require-dev` on the site instead of being merged into `require`, so a pull no longer moves it.
  
  `lps push` no longer answers yes for its steps: confirming production once still covers every step, but a step that uninstalls plugins or libraries, or prunes files, asks first unless you pass `--yes`. The admin's package list shows `require-dev` packages again, marked `dev`. A plugin from before this release keeps installing `require-dev` under `require` as it did, instead of removing it.
- 8cf44ef: `lps pull` no longer writes `composer.json` and `composer.lock` for a project whose site only holds pinned plugins and themes: the files appear once the site has PHP libraries. A push followed by `lps diff` no longer reports Composer drift for the empty `require-dev` the site adds, and the Composer diff header names the site side (`<env> (site)`) instead of showing the environment twice.
- 5c4a376: `lps content copy` takes `--skip-unsupported` (and the `content_copy` MCP tool a `skipUnsupported` input), passed to the push it runs. Without it, a project that uses what the local site can't hold (a snippet plugin that is not active, say) now stops before the local content is replaced, instead of after, with the same message as `lps push`.
- 9c3bee7: Fixes found on real sites. The uncommitted-changes check no longer reports "Not in a Git repository" when it starts from a file such as `loopress.json`, so `lps plugin pull`, `lps theme pull` and `lps theme style pull` refuse to overwrite uncommitted files again. A pinned `secure-custom-fields` counts as an ACF provider for `lps push`. `lps theme pull`, `lps theme push` and `lps diff` skip Global Styles with a note on a classic theme or when no file is tracked. `lps menu push` skips menu locations the active theme does not register, with a warning. `lps option add page_on_front` (and `page_for_posts`, `wp_page_for_privacy_policy`) tracks the page as a path instead of a raw ID. The plugin collision message names `lps plugin push --force`. `lps pull` writes no `composer.json`, `menu-locations.json` or empty `"plugins"` entry for a site that does not use them, and `lps diff` reads a missing locations file like an empty one.
- 07b1f7a: `lps form push` no longer replaces a form it just created with another file of the same push. When the id the site hands out is the one a later file claims, that file is created as its own form instead of overwriting the first, and two files holding the same id are refused before anything is written.
- 213f9c8: Output now says only what happened. A pull refused because of uncommitted files no longer prints "Wrote" or "Pulled" lines first, a dry run lists each page, menu, snippet, form or ACF item once instead of both `unchanged` and `Would push`, and the plugin collision message printed by `lps push` names `lps plugin push --force`, since `lps push` has no `--force`.
- 102f040: Menu files: a `warnings` key written by older pulls is accepted again and ignored, while any other unknown key is a failed push shown and counted as one (no more green line). A push whose `menu-locations.json` names no location the active theme registers says it was skipped, and `lps diff` compares only the registered locations.
- 5290c9c: A function declared outside the class in a hook or route file, or a named function in a block's `render.php`, is now refused at push, with a message saying to make it a method. Either one could make every request (or every page using the block twice) a fatal "Cannot redeclare" that the CLI could not undo.
  
  The plugin also checks the body of a bracketed `namespace App { ... }` for code that runs at load time, as the CLI already did, and both refuse a `declare(...) { ... }` block, whose body runs at load time too.
- 6782600: An option with `"autoload": "auto"`, `"auto-on"` or `"auto-off"` (what `lps option add` writes when WordPress chose the autoload itself) now leaves the autoload decision to WordPress on push (WordPress may reevaluate it when the value changes) instead of forcing an autoloaded option, and `lps diff` no longer reports it as drift. An unknown autoload value is refused with a 422.
- 285ece3: Rollback snapshots, rollback drift checks and `lps diff --against` now see an option's autoload as the site reports it, instead of the `auto`, `auto-on` or `auto-off` written in the tracked file. Only the comparison of your files with the site (`lps diff`, a push preview and the outside-changes check) still treats those spellings as equal to whatever WordPress decided, so a restore puts back the real value and a later change of autoload on the site is seen as drift.
- b9e7272: `lps form push` no longer strips `<script>`, `<style>`, `on*=` handlers or `javascript:` links from a form silently: it refuses, naming the form, each field and what would be removed, and `--overwrite` pushes it stripped. `lps form diff` shows the removal before any push. An option name with a space or a non-ASCII character is now written under its real name instead of its percent-encoded one, which created a new option on every push. `lps option add` refuses a name that starts or ends with a space.
  
  Breaking: a site whose stored API namespace is a WordPress core one (such as `wp/v2` or `wp-site-health/v1`) now falls back to `loopress-api/v1` after the upgrade, so its routes move without a push. Choose a permitted namespace and update the consumers of those routes before upgrading.
- 79b4070: A pull now refuses only when it would change a file with uncommitted changes: an uncommitted file it keeps or rewrites with the same content no longer stops it, so the `lps pull` that `lps init` advises goes through. Option files no longer keep the site's `revision`, so a pull after `lps option push` leaves them as they are. `lps option add`, `lps option pull`, `lps block pull` and `lps theme style pull` now record what they read as the baseline of the next push's outside-edits check, so pushing a newly tracked option, or a change pulled from wp-admin, is no longer refused as an outside change. From a clone that never pulled or pushed, that refusal now says `since the last push`. A `lps theme style pull` of a site with no Global Styles customization records that empty state, so a Site Editor change made during the pull is still caught by the next push.
- bc57653: A pull no longer rewrites a tracked file that already says what the site says. Global Styles, menus, menu locations, ACF objects and options keep their bytes (key order, `var:preset|...` references, one-line palettes, ACF defaults left out, an option's `revision` key), `lps plugin pull` leaves `loopress.json` alone when nothing changed, and `lps pull` no longer creates empty `hooks/` and `api/` folders on a site that has none.
- 016ebe1: With Secure Custom Fields, a field group written without `allow_in_bindings` no longer reads as drift after a push, and the next `lps acf push` is no longer refused by the outside-change check. An absent key is compared as its default, `false`, on both sides.
- b2339a4: `lps snippet pull` skips a snippet whose location has no Loopress equivalent (a WPCode snippet before the content, or on a WooCommerce hook) and names it with that location. It used to write the type's default location, so pushing that untouched pull moved the snippet on the site. `lps diff` leaves such a snippet out too, rather than reporting it as missing from the repo, and `lps snippet push` refuses to move it out of that location unless `--overwrite`.
- 274d99c: `lps snippet push` refuses a snippet sidecar with a wrong type (`"active": "0"` used to activate the snippet, `"priority": "5"` became 10) or an unknown key (`actve`, `nmae`), naming the file, instead of pushing defaults. An empty or missing description now stays empty on the site, instead of being filled with "Imported from <path>". A missing snippets directory reads as no snippet, so `lps snippet push` names the site snippets it leaves in place, and the next `lps push` still runs the snippet step after the last snippet file was deleted, when the last push or pull of snippets from this machine to that site saw some.
- 6c2e8c4: `lps menu push`, `lps theme style push` and `lps validate` refuse a menu or Global Styles file with a misspelled key (`itmes`, `stlyes`) instead of pushing it as an empty menu or empty styles. A menu file now needs `items` (an empty menu is `"items": []`).
- 0791854: Writes now do what they report. A page push with a template the active theme does not offer is refused before the page is created or updated. `lps snippet rollback --json` prints only its JSON on stdout, so the MCP `snippet_rollback` tool works, and `restored.removed` lists only what was deleted. `lps content copy` reads every post and term from the source before emptying the local site, and refuses a source that is the same site as `local`. `lps diff` is clean after `lps pull` when the site's `composer.json` holds the plugins a plugin push wrote. On Loopress Light, `lps push --skip-unsupported` skips a missing ACF instead of failing on it, and the hint says to install it in wp-admin.

## 0.39.0

### Minor Changes

- efedf7c: `lps eject` now runs `composer install --no-dev --optimize-autoloader` in the plugin folder when the project has Composer libraries and `composer` is on the PATH, so `vendor/` is ready before you zip the plugin. If Composer is missing or the install fails, the files stay written and the command prints the manual step and still succeeds. `--dry-run` lists the step without running it. Composer reaches Packagist, so an eject of a project with libraries needs the network.
- 8999f62: `lps eject` now ejects dynamic blocks (`register_block_type()` on each folder, same `loopress/<slug>` names) and no longer refuses a project with apps: apps are left out, with a note to replace them before switching.
- 2270a9f: `lps composer push` and `lps doctor` warn when another plugin's copy of a library of your `composer.json` answers first on the site, naming the plugin, its version and yours. A warning only: the push succeeds and the doctor check never fails the run. `lps composer push --json` reports them in a new `collisions` field.
- a1a9afc: Require Node.js 22.13 or later. `lps` now runs `git` and `composer` through cross-spawn, so Windows command resolution and argument escaping work the same as on Linux and macOS (`composer.bat` included). Both programs are still looked up only in the absolute `PATH` entries, never in the project folder.
- a5fc900: Require Node.js 22.3 or later: `lps promote` copies the project with `fs.cp`, stable since Node 22.3.
- 86dc11d: `lps project link` now adds what is missing on either side: it brings down the projects and environments your config lacks (no confirmation), asks before linking a local project or environment to the cloud one with the same name, sends up the ones Loopress has no match for (no confirmation, URLs that differ are never updated), and prints "Nothing to do" when both sides already match. `lps project import` is removed, with no alias: use `lps project link`. Environments brought down still need an Application Password, run `lps project config` for each one.
- b733fb1: `lps theme template` is now `lps theme child` (`push`, `list`, `diff` and `rollback`, same flags and behavior), and the MCP tools `theme_template_push`, `theme_template_list` and `theme_template_rollback` are now `theme_child_push`, `theme_child_list` and `theme_child_rollback`. The `loopress.json` key `snippetsDir` is now `snippetDir`: the old key is still read, with a warning, when `snippetDir` is absent. The documentation reference pages say pull and push instead of download, deploy and sync.
- def8992: Command descriptions use the Loopress vocabulary: `lps init` "Create loopress.json in the current directory", `lps project rm` "Remove projects or environments from this machine" (on a project linked to the console it now says the console project still receives reports, and where to delete it), `lps promote` "Pull every tracked resource from <from>, then push it to <to>", `lps option add` "Read a WordPress option", and `lps content copy` replaces the local environment's content. `lps plugin status`, `lps theme status`, `lps plugin push` and `lps theme version push` now report `clean` instead of `in-sync` (JSON `status` field and messages). The CLI reads the plugin's new `resources` capability list and falls back to `modules`.

### Patch Changes

- f77bc35: On a site running an ACF older than 6.1, `lps acf` and the aggregate commands now say "ACF 6.1 or later is required, the site runs X" and suggest updating ACF, instead of "ACF is not active".
- 1339e1c: `lps diff` no longer reports Composer as changed when two environments differ only by their PHP patch version, Composer version or package publication times. Any other difference in `composer.json` or `composer.lock` still shows.
- b1ebbab: `lps content copy` now brings the source's site logo and site icon to the local site.
- 2e76007: `lps composer init` writes a `composer.json` for PHP libraries only: no `composer/installers`, no `allow-plugins`, no `installer-paths`, no WPackagist repository. Its last message now points WordPress.org plugins and themes to `loopress.json`.
- c934f1a: An `environments.<name>.exclude` pattern now also matches a file or directory at the top of the project whose name starts with two dots (`..cache`): such a path was taken for one outside the project and never excluded. The warning about a link to another environment now shows the whole URL of a JSON-escaped link (`https:\/\/staging.example.com\/about`), not only its host.
- a629445: `hide-title` hides only the page's own title block, in the plugin and in a plugin from `lps eject`. It no longer hides the post titles of a Query Loop on the same page.
- 8b49ca1: `lps init` now tells you to commit `loopress.json` and `.gitattributes` before the first `lps pull`, which refuses to run over uncommitted files. The "Take Over an Existing Site" guide follows the same sequence.
- 3c1d2f7: A request refused by a Loopress permission check, such as a code push by a site administrator on a multisite network, now shows the plugin's reason instead of "Authentication failed".
- 293bf13: On an environment of type `production`, `lps <resource> rm` now asks "Remove from production" and a rollback asks "Roll back production" instead of "Push to production". `lps push --only snippet` (or any selection without plugins or Composer) no longer fails on an invalid `composer.json`.

## 0.38.0

### Minor Changes

- c333690: The WordPress Application Password of each environment is now stored under the `appPassword` key of `config.json`, and printed under that key by `lps project export` (it was `token`, which is not the Loopress account token). Existing configs and `LOOPRESS_CONFIG` secrets that still use `token` keep working with no warning; the CLI only writes `appPassword`.
- d491697: The Application Password the CLI creates is now named `Loopress CLI (<machine>)`, in the browser authorization flow and on rotate, so a site's wp-admin tells apart the passwords of each developer machine and you know which one to revoke when a person leaves.
- 739871b: A push now refuses when it cannot check the site for changes made outside Loopress: the site's plugin has no push log or does not report changes, or reading it fails. Update Loopress Full, or pass `--overwrite`. A site Loopress never pushed to still pushes, and `--dry-run` only warns.
- dfaba02: `loopress.json` is what WordPress sees (plugins, themes, their active state), `composer.json` is what your PHP code needs (libraries). A `composer.json` no longer takes over the plugins and themes of `loopress.json`: adding a library does not change how your plugins are declared. `lps plugin push` and `lps theme version push` always read `loopress.json`, `lps plugin pull` and `lps theme version pull` always write it, `lps composer push` sends the libraries only, and `lps composer pull` leaves the `wpackagist-*` entries out of `composer.json`. A `wpackagist-plugin/*` or `wpackagist-theme/*` entry in `composer.json` is now an error for `lps validate` and the push commands, and the message gives the block to paste in `loopress.json`. The `--activate` flag of `lps plugin push` (and the `activate` input of the `plugin_push` tool) is removed, `loopress.json` records the active state.
- 3638ab1: A pull now refuses to overwrite or delete local files that have uncommitted changes in Git. It names them and stops before writing anything, so work Git cannot bring back is never lost silently. Commit or stash the files, or pass `--overwrite` to replace them. `--dry-run` lists what would be refused, outside a Git repository nothing is checked (a notice says so), and the MCP pull tools take an `overwrite` option too.
- 7dbe894: REST routes are now named after WordPress's own word. `lps api` becomes `lps route` (`lps route push`, `pull`, `list`, `diff`, `rm`, `rollback`), `--only api` and `--skip api` become `route`, the `loopress.json` key `apiDir` becomes `routeDir`, its default directory `api/` becomes `routes/`, and the MCP tools `api_*` become `route_*`. The old command, flag value, key and an existing `api/` directory are still read with a warning, and will be removed at 1.0. Rename them now: `git mv api routes`, and `apiDir` to `routeDir` in `loopress.json`.
- 0b01bbe: Every `rm` (`cpt`, `taxonomy`, `meta`, `role`, `pattern`, `api`, `hook`, `block`, `snippet`, `option` and `app`) now saves a snapshot of what it deletes before deleting it, so `lps <resource> rollback` puts it back, including an object that has no file in your repo. The command prints `Undo with lps <resource> rollback.` once it is done. A `--dry-run` saves nothing, and an `rm` stops without deleting when the site's state cannot be read.
- 6b99c25: `lps hook rollback` and `lps api rollback` now do what their push did: a hook file or a REST route file the push added is deleted from the site. The objects to delete are listed first, a terminal asks and `--yes` skips the prompt (without a terminal, the rollback refuses without `--yes`). Configuration rollbacks stay additive and still name what they keep. `--overwrite` now overrides the outside change check on every rollback, as on a push, and `--yes` only skips prompts: a CI job that used `rollback --yes` over a change made on the site needs `--overwrite`. The MCP rollback tools take `overwrite`.
- 89d12ed: `lps pull` of an environment of type `production` now records the WordPress and PHP minor versions it runs in `loopress.json` (`"runtime": {"wordpress": "6.6", "php": "8.1"}`), and `lps status --env <name>` prints them. Other environment types never write it, and a plugin too old to report the versions leaves it untouched.
- 82833ba: Rollback and the outside-edit check now work from CI, a teammate's laptop and MCP pushes. After a push, the CLI also stores its rollback snapshot on the site (needs a plugin that has the snapshot routes), and `lps <resource> rollback`, `--list` and the check for changes made outside Loopress fall back to it when this machine has no local snapshot. `lps <resource> rollback --clear` deletes the snapshots of a resource, on your machine and on the site. Against an older plugin the CLI keeps its local snapshots and warns once.
- 77bd0d3: New `lps smoke` command: after a push, it requests the home page and the link of every page Loopress manages, and fails on a 5xx, a WordPress critical error page or a hook that recorded a runtime error. It prints one line per URL, supports `--json`, and exits `1` on a failure. A 404 or 403 is not a failure. The MCP server gets a matching `smoke` tool.
- 2f45ce6: `lps snippet push` no longer deletes the site snippets that have no local file (a snippet created in wp-admin, for instance). It leaves them in place and names them, and `--prune` deletes them, like `lps plugin push --prune`. The top-level `lps push` and the MCP `snippet_push` tool follow: the MCP tool takes `prune` instead of `noPrune`. `--no-prune` is still accepted.

### Patch Changes

- c94b2ba: The outside-edit check now works from CI and on a fresh checkout. With no local pull or push to compare with, a push reads the site's push log and refuses to overwrite a resource that was changed on the site since its last push (naming the date and the Application Password of that push), unless `--overwrite` is passed. A site whose plugin predates the push log only prints a warning.
- a76c24b: `lps diff` now skips a resource the project doesn't use, the same way `lps push` reports it as "not configured, skipped". A project without `composer.json` or a `menus/` directory no longer sees the site's Composer files or menu locations as removed, so `lps push` followed by `lps diff` is clean on a fresh site.
- 1146e89: `lps plugin push --prune` no longer deactivates premium plugins. It only deactivates active plugins missing from `loopress.json` that WordPress.org knows. The others, and any plugin whose WordPress.org lookup fails, are skipped with one `skipped <slug>` line each, and listed as `pruneSkipped` in `--dry-run` and `--json`.
- 281cbab: A pull now records the content it wrote as the baseline of the outside-edits check, instead of reading the site a second time. A change made on the site while a pull was running is no longer taken for already seen, so the next push warns about it instead of overwriting it.
- 313de90: A push now stops before writing anything when the site's current state cannot be read, instead of skipping the check for changes made on the site outside Loopress. `--overwrite` skips the check and pushes without a rollback snapshot.
- 05f1cbb: `lps cpt rm`, `taxonomy rm`, `meta rm`, `role rm`, `pattern rm`, `api rm`, `hook rm`, `block rm` and `snippet rm` now apply the production guard like a push does: on an environment of type `production`, `--yes` alone is refused outside a recognized CI, and a terminal still asks. Dry runs are unchanged.
- 3e44504: Internal cleanup of async wrappers that never awaited anything. No change in what the commands do.
- a613c8b: `lps plugin push`, `lps composer push` and `lps theme version push` no longer uninstall anything silently in a non-interactive shell such as CI: they now fail, naming what would be removed, until you re-run with `--yes`.

## 0.37.0

### Minor Changes

- 04337d0: `lps app push` now saves a rollback snapshot with a copy of the bundles it sent, and `lps app rollback` puts back the builds the last push replaced: it uploads the files of the previous build, then commits it. A push whose bundles are above 25 MB saves no snapshot and says so. The MCP server gets `app_rollback`.
- 08c1048: `lps eject` now also turns API routes (`api/`), shared classes (`lib/`) and the Composer libraries of `composer.json` into the generated plugin: each route is registered with `register_rest_route()` under the same namespace and paths, with the same permission rules, `lib/` keeps its `LoopressLib\` autoloader, and the libraries are listed in the plugin's own `composer.json` (run `composer install --no-dev` in the plugin folder before zipping it). Apps and dynamic blocks are still refused, with the list.
- b75b9f1: New `lps eject` command: turns the project into one standard WordPress plugin, so the site keeps working with Loopress deactivated and uninstalled. It reads the repository only, needs no network or account, and writes `eject/<project-slug>/`: post types, taxonomies, post meta, block patterns, roles, hooks, static pages and the child theme stylesheet become plain WordPress calls, and the plugin stays idle while Loopress is still active. API routes, `lib/`, Composer libraries, apps and dynamic blocks are not ejectable yet: the command then refuses with the list and writes nothing. `--dry-run` lists what would be generated, `--out` picks the folder, `--force` replaces it.
- 8f83acb: Changing an environment of type `production` without a terminal now needs `--yes` and a recognized CI provider (GitHub Actions, GitLab CI, CircleCI and the other providers `ci-info` knows). `--yes` alone in a plain shell, or with a bare `CI=true`, is refused. Production checks (the promote warning, the prune confirmation) and the plain HTTP allowance for local environments now follow the environment's type, never its name.
- 831cc0a: `lps snippet push` (and the snippets step of `lps push`) now deletes site snippets that have no local file, like `lps hook push` and `lps api push`: they are listed first, `--dry-run` shows them, `--no-prune` keeps them, and production asks before deleting. It refuses when the snippets directory is empty but the site has snippets. New `lps snippet rm <id>` (and `snippet_rm` in the MCP server). A snippet id in a sidecar that has never been pushed to the environment is now checked against the site: if the snippet there has another name, the push refuses and names both, `--overwrite` forces it.
- 297cecb: Crash reporting is now opt-in. The CLI asks once, in the first interactive command (default no), and sends nothing until you say yes. Non-interactive shells and CI never ask and never send until you have run `lps telemetry enable`.

### Patch Changes

- 146aa7d: `lps app rollback` now works after the first push of an app from a machine: before uploading, `lps app push` reads the build it replaces from the site when no earlier snapshot has it, downloading only the files the new build overwrites or drops. The rollback also removes an app the push created, never one that existed before. A push whose bundles are above 25 MB still saves a snapshot, without the bundles: its rollback refuses to put back a build before changing anything, and says why.
- 13a13ae: A file a push cannot read (corrupted JSON, a menu with no slug) is now handled the same way for every resource: one warning per file, the other files are still pushed, then the command exits non-zero naming what was left out instead of printing "All pushed". `lps option pull` says "no longer present on WordPress" like the other resources, `lps push --dry-run` no longer prints both `unchanged` and `Would push` for an option, and the deployment record and the drift report now share one 3 second wait for a slow cloud per run.
- 1cfd53c: The npm READMEs match the code again: the CLI README is regenerated (no more removed `seo` and `theme-styles` commands, about 60 missing commands added) and a test now fails when a command is missing from it, and the MCP README lists `lps eject` under the commands without a tool.
- c4cd08d: A first `lps pull` then `lps push` on a site with no API route or hook no longer stops on the empty-directory guard: pruning is refused only when the site holds files the push would delete, and the message names options the command accepts. Inside `lps push` a refused prune no longer stops the other steps, it is reported at the end with a non-zero exit. An existing but empty resource directory now counts as unused, and the failure message no longer ends with a double period.
- 073f0c4: On Loopress Light, `lps composer push`, `lps app list`, `lps plugin push` and `lps theme template list|push|diff|rollback` now answer `Not supported by <site>: ... need Loopress Full` (exit 2) instead of a raw 404. `lps diff` names the same reason for a resource the site cannot hold, and the push, pull and promote refusals end with a hint to pass `--skip-unsupported`. `lps plugin outdated`, `lps plugin update` and `lps plugin audit` work from `loopress.json` alone, with no configured project or environment. `lps option add` checks a reserved Windows file name before any request to the site.
- 2f54acb: A page or block pattern that starts with block markup (`<!-- wp:paragraph -->`, as exported by the block editor) is no longer refused as an unknown header key: a leading comment starting with `wp:` is kept as content.
- 2beccdd: Pull and push are safer around what the site held. The CLI now records, per resource and environment, what the site held at your last pull or push (git-ignored, in `.loopress/last-seen/`). A pull removes a local file only when the site held it before and no longer does: a file you created and never pushed is kept and listed as "not on the site yet", and on a fresh clone every file is kept. The push guard against changes made outside Loopress compares with that record, so a pull moves its baseline and a pull followed by a push is no longer stopped by an edit you just pulled. `lps pull` followed by `lps diff` now reports everything in sync: `plugin pull` no longer adds an empty `require` to `composer.json` when it has nothing to pin, and a theme with no Global Styles customization is no longer listed as a removed entry.

## 0.36.0

### Minor Changes

- 0875324: The namespace of your custom API routes now lives in `loopress.json` as `api.namespace` (default `loopress-api/v1`). `lps api push` sends it before the routes, `lps api pull` writes the site's value, `lps api diff` and `lps diff` report a difference, and `lps validate` checks the format, refusing `loopress/v1`. `lps project push` no longer sends Application Passwords to the Loopress API: it only syncs project and environment names and URLs, so each developer creates their own Application Password with `lps project config`.
- c13eef2: Environments now have a type (`local`, `staging` or `production`) next to their name. `lps project config` asks the type first, then the name (free text, defaults to the type). The production confirmation in the CLI and the production refusal of the MCP server follow the type, so an environment called `live` or `prod` is protected like `production`. An environment saved without a type is refused until you run `lps project config`. The CLI also warns, without blocking, when the site's `wp_get_environment_type()` differs from the configured type.
- d58aded: `lps hook push` and `lps api push` now mirror the repo: a hook or API route file on the site with no local counterpart is deleted in the same all-or-nothing push, listed as `Pruned: <name>` (also with `--dry-run` and `--json`), so a file removed from Git no longer keeps running on the site. Pass `--no-prune` to keep them, `lps push` and `lps promote` inherit the new default. The push refuses to prune, naming the path, when the local directory is missing or has no PHP file, files under an excluded path are kept, and `production` still asks for confirmation (`--yes` in CI). `lps hook rollback` and `lps api rollback` restore a pruned file. The MCP `api_push` and `hook_push` tools take `noPrune` instead of `prune`.
- 8ff2508: New `lps project export --env <name>` prints a `config.json` holding only the current project and that one environment, to store as a CI secret (`LOOPRESS_CONFIG`) instead of your whole configuration, so an agency no longer leaks every client's credentials into one repository. After `lps project rotate` or an automatic 90-day rotation, the CLI now reminds you that the CI copy of the credentials is revoked and how to refresh it.
- 2047b2f: Renamed `lps project push` to `lps project link` and `lps project pull` to `lps project import`, so `push` and `pull` only mean "talk to the WordPress site". `link` no longer sends application passwords to your Loopress account (it never needed to), and `import` reminds you that imported environments need an app password (`lps project config`). `lps project config` now offers to link the project when you are logged in, and a deployment record or drift report that matches no environment on your account prints a hint to run `lps project link`. `lps api push` no longer sends a request to a route that no longer exists.
- 3df9ead: New `lps plugin rollback`, `lps theme version rollback` and `lps composer rollback`, with the MCP `plugin_rollback`, `theme_version_rollback` and `composer_rollback` tools. `lps plugin push`, `lps theme version push` and `lps composer push` now save a snapshot of the site's installed plugins, themes or `composer.json` and `composer.lock`, and the rollback syncs Composer back to it: a package the push installed is uninstalled, one it uninstalled is reinstalled, re-pinned versions go back, and each plugin gets its active state back. `lps push` and `lps promote` save the plugin and Composer snapshots through those pushes, `lps theme push` the theme version one, and a `lps plugin push` from a `composer.json` saves a Composer snapshot too. A rollback that downgrades a package warns, also with `--dry-run`, and needs `--force`, since a downgrade does not undo database migrations. Composer resolves the earlier `composer.json` again instead of replaying its lock, and lists any package that resolved to another version.
- 80790ad: `lps page rollback` and `lps theme template rollback` undo the last page or template push, the same way as every other rollback (`--list`, `--to`, `--dry-run`, the drift check and the production confirmation). The template rollback mirrors like its push: it brings back a template or part the push removed and removes one it added. The theme CSS comes back when the snapshot holds the CSS the site had before the push (pushed from the same machine, or none), otherwise the rollback keeps the pushed CSS and says so. `page_rollback` and `theme_template_rollback` are the matching MCP tools. `lps page diff` now also compares the full-width, hide-title and template headers.
- 7c6acd9: `lps push` and every `*:push` command now send the subject line of the current Git commit with the deployment record, so the console can show readable text for each push. No commit subject is sent outside a Git repository.

## 0.35.0

### Minor Changes

- ad8ddb8: When a console token is available, a `plugin push` (and a full `push`, which runs it) now includes the plugins listed in `loopress.json` (slug, version, active) in the deployment it reports, and `lps plugin audit` sends its advisories and health notes to the console. Both are best effort: output and exit codes are unchanged, and without a token nothing is sent.
- b3376ed: New `lps plugin outdated`: compares each plugin of `loopress.json` to the latest WordPress.org version and prints the slug, current and latest versions and the jump (major, minor, patch). Plugins not on WordPress.org are listed as unknown, `--json` gives a machine-readable result, and the command exits 1 when a plugin is behind, so it works in CI. New MCP tool `plugin_outdated`.
- 2cef16c: New `lps plugin update [slug...]`: rewrites plugin versions in `loopress.json` to the latest WordPress.org release, for every plugin or only the named ones, without touching the site (`lps plugin push` applies them). `--minor` and `--patch` cap the jump, `--dry-run` previews and `--json` lists the changes. New MCP tool `plugin_update`.
- c00239d: `lps push` now records a single deployment in the console, `push`, with the status of each of its steps, instead of one record per step. A slow or unreachable console now delays a push by at most one 3 s timeout instead of one per step. A resource pushed alone (`lps acf push`) keeps its own record.
- 420c5a3: Breaking: `lps snippet publish` and `lps api publish` are removed. Loopress no longer stores snippets or API routes in your account; use `lps snippet push` and `lps api push` to send them straight to your WordPress site.

### Patch Changes

- f0328ae: A 403 whose body is not a WordPress JSON error is now reported as a probable firewall or security plugin block (ModSecurity, Imunify360, Wordfence) instead of a credentials failure, in every command and in `lps doctor`. WordPress's own 403s keep the credentials hint.
- 8bafdc8: Updates dependencies to pick up security fixes, including `tty-table` 7 behind `lps option list` (its table output is unchanged).
- 4d16591: `lps plugin audit` (and the MCP `plugin_audit` tool) no longer aborts when wpvulnerability.net answers `"vulnerability": null`, its value for a plugin without advisories. It now reads as no advisory; any other unexpected shape is still rejected.
- 2cef16c: `lps plugin outdated` now reports a plugin closed on WordPress.org as `closed` and exits non-zero, instead of listing it as unknown.
- 692ccc0: `lps plugin push --force` now leaves a taken-over plugin in the state `loopress.json` asks for in a single push (an inactive plugin pinned with a version string is activated), and activates the folder Composer installed. When the plugin it replaces lives outside that folder, such as core's `hello.php` for `hello-dolly`, the old copy is deleted instead of staying next to the new one. A plugin pin object with an unknown key (`{"version": "1.0", "activate": false}`) is now reported by `lps validate`, with a hint for a likely typo, and refused by `lps plugin push`.
- 5ef8768: Single-resource commands (`lps hook push`, `lps acf list`, `lps block pull`, ...) now read the site capabilities first. On a site that can't hold the resource, such as hooks on Loopress Light, they print the same "Not supported by this site" message as `lps push`, with how to fix it, instead of a raw 404.
- 498437b: On Windows, `snippet push` and `form push` now retry the file rename a few times when an editor or antivirus briefly holds the file (EPERM/EBUSY). Option names that Windows reserves as device names (`CON`, `NUL`, `COM1`...) are now rejected with a clear error by `option add` and `lps validate`.

## 0.34.0

### Minor Changes

- aeea005: Deployments reported to the console now include the command that ran, the current Git commit and whether the working tree had uncommitted changes. Outside a Git repository only the command is sent.
- 5042773: `lps diff` now sends its result to the console when a token is available: the verdict, the exit code and, for each difference, the resource, the id and the kind of change (never file contents). It is best effort and never changes the exit code or the `--json` output. Nothing is sent without a token or when comparing two environments with `--against`.
- 2df0d69: Hold files back from an environment with `environments.<name>.exclude` globs in `loopress.json`. `lps push`, `lps diff` and `lps promote` leave them alone on that environment: never pushed, pruned or mirrored away. `lps diff` lists them as held back without counting them as drift, a push names them, and `lps validate` warns about a glob that matches no file.
- c09a598: `lps option push`, `lps page push`, `lps theme template push` and `lps pattern push` now warn when a pushed value, page, template, template part or pattern holds an absolute URL to another environment of the project (a staging link about to land on production), `--dry-run` included. The URLs are never rewritten and the push still goes through; relative paths, links to the target environment and external links pass silently.
- 5ec57f8: `lps push` gains `--only` and `--skip`, with the same resource ids as `lps dev` and `lps diff`: comma-separated or repeated (`--only acf,page`, `--skip plugin --skip composer`). A resource left out is reported skipped and never checked against the site, and the run keeps its usual order. `lps dev --only` now takes singular ids (`snippet`, `page`, `hook`, `plugin`...), like the other two commands.
- 3336323: Rename the `loopress.json` directory keys to the singular form used by the others: `hooksDir` is now `hookDir`, `optionsDir` is now `optionDir`, `appsDir` is now `appDir` and `themeStylesDir` is now `themeStyleDir`. The old keys are no longer read, so rename them in existing `loopress.json` files.
- 22368b6: New opt-in `--skip-unsupported` flag on `lps push`, `lps pull` and `lps diff`, passed on by `lps promote`. A resource the project uses but the site can't hold (ACF inactive, no form or snippet plugin, a Full feature on Loopress Light) is reported skipped with its reason instead of refusing the push or failing the pull, the run exits 0, `--json` carries `status: "skipped"` and the reason, and a final warning lists the skipped resources with how to fix them. Without the flag nothing changes. The MCP `push`, `pull`, `diff` and `promote` tools take a matching `skipUnsupported` input.

### Patch Changes

- d7a8e80: `lps project config` no longer ends with a hint about changing the active project or environment. The CLI test tooling moves to Vitest 5.
- 5ec57f8: `lps doctor` now tells "Application Passwords disabled for this account" apart from bad credentials, instead of sending you to `lps project config` when the account simply can't use Application Passwords. Wrong usernames and passwords keep the existing hint.
- 85af14c: Task labels no longer render one letter per line when the terminal reports no width (for example `script` without a size). The CLI now prints plain task lines in that case.
- f1fbed3: Handle plugin dependencies (`Requires Plugins`): `lps plugin add` also adds the plugins a plugin requires (e.g. `woocommerce` for `dokan-lite`), and `lps plugin push` activates dependencies before the plugins that need them instead of failing on WordPress's `plugin_missing_dependencies` refusal.
- 7c15780: `lps push` no longer refuses a fresh site (CI, a new staging) because ACF, a form or a snippet plugin isn't active yet, when the project has no `composer.json` and `loopress.json` pins that plugin active: the run's plugins step installs it before the steps that need it. `--dry-run` skips those steps, since nothing gets activated to preview against.
- 86cab32: `lps push` now skips every resource the project has no local directory for ("not configured, skipped"), instead of running it on an empty directory and sending a request to the site for each: post types, taxonomies, post meta, roles, menus, options, API routes, hooks, dynamic blocks, patterns and pages. On Loopress Light, a Full-only resource the project does use is still refused upfront.

## 0.33.0

### Minor Changes

- 0bf479c: Dynamic blocks (Loopress Full): `lps block push | pull | list | diff | rollback | rm` and the `block_*` MCP tools deploy `blocks/<slug>/` folders (`block.json` + `render.php`, optionally `style.css` and `view.js`) registered as the server-rendered block `loopress/<slug>`. Each block's CSS and JS load only where it renders, it works inside a Query Loop, and a `render.php` that throws renders nothing instead of breaking the page. `lps push`, `lps pull`, `lps diff` and `lps validate` include them.
- 4613ded: Loopress Light no longer breaks the aggregate commands. `GET loopress/v1/capabilities` now lists the site's `modules`, and `lps pull`, `lps push` (dry run included), `lps diff` and so `lps promote` skip a Full-only step ("needs Loopress Full") when the project has no files for it. When it does, `lps push` refuses before pushing anything, `lps pull` and `lps diff` report it. `lps push` and `lps theme push` skip templates and parts when the project has none, even with `activateChildTheme` (use `lps theme activate` for an empty child), and `lps theme template push` alone refuses with "Nothing to push". The removed SEO module warning is gone.
- da7d681: The plugin now exposes `loopress/v1/capabilities` (edition, version, environment type, ACF/form/snippet integrations, active theme and Loopress child theme), and the CLI requires it: an older plugin is asked to update. `lps push` refuses upfront, with the fix, when the project uses snippets, forms or ACF the site can't hold, instead of failing at that step after pushing everything before it. New `lps theme activate` (the Loopress child theme by default, which starts from its parent's theme mods and Global Styles) and `"activateChildTheme": true` in loopress.json to keep the child active on `lps theme template push`. Global Styles keep the parent's file name while the child is active. `lps content copy` activates locally the theme and plugins active on the source. `lps doctor` reports the site's capabilities.

### Patch Changes

- 47d5a68: Consistency fixes from the 2026-10-27 audit. `lps api` and `lps hook` help examples pass the directory as a positional argument (there is no `--path` flag), and the public-route warning links to docs.loopress.dev. `lps --help` describes the `app`, `form`, `hook`, `menu`, `option` and `page` topics. The MCP server reports its real version, and its missing-project error names `lps init`. Docs: API route and hook pushes are all or nothing, the declared resources appear in the workflow page, plus the snippet sidecar fields, the `project config` prompts and the push exceptions that do delete.
- cbe0bd9: Fix three CLI edge cases: `lps plugin audit` now aborts on a malformed vulnerability response instead of reporting it as clean, composer pull no longer treats a wpackagist theme as the provider of a plugin with the same slug (or the reverse), and `"show_in_rest": null` in a meta file is now rejected.
- b038a67: `lps plugin audit` now reads WordPress.org's `last_updated` date form, so abandoned plugins are flagged again. `lps option list` keeps a `COLUMNS` value you set. The top-level code check now catches code placed right after an attribute (`#[Attr] foo();`).
- f24e50f: Narrow untyped data at the boundary instead of casting it. Malformed local files now fail with a clear error instead of crashing later: a `composer.json` with a non-string version, a non-object `loopress.json` or Global Styles file, an app `package.json` with non-string scripts. A malformed `auth.json` reads as logged out, an invalid snapshot file is skipped in listings, and an error thrown as a non-Error now shows its text instead of `undefined`.
- b698800: Validate local option files, `loopress.json` plugin pins, `composer.json` sections and declared type arguments with zod. `lps validate` now reports a `composer.json` that is not a JSON object instead of crashing.

## 0.32.2

### Patch Changes

- ac984c0: `lps diff`, push dry runs and the outside-edit check no longer report drift on ACF field groups or Global Styles that are in sync. ACF stores every setting with its default (`wrapper`, `aria-label`...), which a hand- or agent-written field group leaves out: the local files are now compared as the site would store them, through a new read-only plugin route (`POST loopress/v1/acf/normalize/<type>`) that runs them through ACF's own validation without saving anything. Global Styles now compare a preset list and its origin-keyed form (`palette: [...]` and `palette: {custom: [...]}`) as the same, and a `var:preset|color|base` reference as its `var(--wp--preset--color--base)` expansion, the two forms WordPress rewrites on save. With a plugin older than this release, ACF files are compared as written, as before. If the site can't be read for the outside-edit check after an earlier push, the push now stops instead of skipping the check.

## 0.32.1

### Patch Changes

- 26fb36c: `lps validate` and `lps hook push` no longer reject a hook whose method outputs a template (`?> <p>...</p> <?php` inside the class) as "code outside the class": only inline HTML at the top level of the file is flagged, as the plugin does.

## 0.32.0

### Minor Changes

- 3f3beb9: `lps init` no longer asks for a snippet provider. Most projects never use snippets, and the question came before any choice about them. To use snippets on a site that has neither Code Snippets nor WPCode, run `lps plugin add code-snippets` (or `insert-headers-and-footers` for WPCode).
- 35310b3: The MCP server now tells a connecting agent what a Loopress project is and links the documentation of each file format, so an agent writes a Loopress hook instead of plain WordPress code. `lps validate` (and the MCP `validate_local` tool) now runs the same checks on hook and API route files as push: a valid file name, `declare(strict_types=1);` exactly once, and no code outside the class (a hand-written `ABSPATH` guard included, the plugin adds its own), and `declare(strict_types=1);` as the first statement. Those problems now surface before push; PHP syntax and class-name collisions are still checked by the server at push.
- ad06a9a: `lps page push` can now take over a page with the same slug that Loopress did not create, instead of refusing it. It lists those pages and asks once, or takes them over directly with `--overwrite` (required in CI and through the MCP server). The page keeps its URL and ID, so menus, links and SEO data keep working, and its original content is saved as a WordPress revision first.
- ad938a6: `lps push` and `lps pull` (and so `lps promote`, `lps content copy`, `push_all` and `pull_all`) now include Global Styles once the project tracks them, on a site whose active theme is a block theme, and skip them with a one-line note otherwise. Theme versions stay with `lps theme push`. ACF, forms and snippets are skipped when the project has no directory for them, so `lps push --dry-run` (and the `push_all` preview) no longer fails with a 409 on a site without a form plugin, and `lps diff` no longer reports such a resource as inconclusive.
- df54b2d: A push's dry run now says what it would change: each local item is `created`, `changed` or `unchanged` against the site, in the human output and under `changes` in `--json` (existing fields are kept). `lps acf push` also names the fields added, changed or removed in a changed field group, and `lps theme template push` lists templates, parts and CSS files separately, with `removed` for a file the child theme would drop. `lps push` and `lps theme push` now return each step's own result. The MCP push tools' previews are these results, and their descriptions now tell the agent so. The plugin's child theme endpoint reports a hash of each CSS file, so the dry run can tell whether the theme CSS changed.
- 515153d: `lps scf` is now an alias of `lps acf`, for sites running Secure Custom Fields instead of ACF.

## 0.31.0

### Minor Changes

- 60ef881: New `lps content copy <from>`: replaces the local site's posts, pages, public custom post types and terms with those of `<from>`, then pushes the project to the local site so tracked configuration wins. Media stay served by the source site, users, comments and orders are never copied.
- 5bb3a54: `lps hook list` shows the last error each hook file threw while running, and `lps doctor` gets a "Hooks load and run without errors" check that fails on a hook that couldn't load or keeps throwing. Needs the matching plugin release.
- ad4500c: A push no longer silently overwrites changes made on the site outside Loopress (wp-admin, another tool). Before writing, it compares the site with the state your last push from this machine left it in, using the existing rollback snapshots: an object changed there since, that the push would write a different version over, stops the push and is named (a terminal asks instead, a `--dry-run` only warns). Pass `--overwrite` to push anyway, `--yes` doesn't imply it. Pages now keep snapshots too, for this check.
  
  `lps push` stops at the first resource that fails and lists the ones it didn't attempt, instead of pushing the rest on top of a failed dependency (hooks without the Composer packages they use). Plugins and Composer are skipped when the project doesn't manage them.
  
  A site that can't be reached now says why (connection refused, host not found, timeout) with a hint to run `lps doctor`, instead of an empty reason, and `lps diff` prints an error shared by every resource once. Its header reads "local files" instead of "local → local".

### Patch Changes

- 90779f2: `lps snippet push` keeps an HTML snippet's inline `<?php ... ?>` block instead of stripping it, keeps the description from the snippet's `.json` file instead of replacing it with "Imported from <path>", and skips, with a failed push, every file whose id another file also uses, instead of letting the last one silently overwrite the other on the site. `lps diff` now shows a removed `<?php` on a non-PHP snippet as drift. `lps validate` accepts the `{"version", "active"}` plugin pin `lps plugin pull` writes for an inactive plugin. `lps promote` takes `--overwrite`, passed to its push, and says the local files may already hold part of `<from>` when its pull fails. `lps hook list` says "an action", and `lps doctor` no longer repeats "failed to load". `lps push` skips snippets on a project with no `snippets/` directory instead of ending on an ENOENT error. `lps form push` writes the id WordPress assigned into a new form's file, so the next push updates that form instead of creating a duplicate. `lps theme version pull` skips a theme with no version, the Loopress child theme included, instead of pinning it to an empty version `lps theme version push` then fails on. `lps plugin audit` reads the affected version range wpvulnerability.net actually returns (`operator`), so it no longer reports every advisory ever published for a plugin, audits a `latest` pin as the newest WordPress.org release, decodes HTML entities in advisory names, and keeps its `--json` output when it exits with 1. `lps composer push` names the WordPress.org plugins and themes the site has and composer.json lacks, which the push uninstalls, on a dry run too, and asks before uninstalling them in a terminal. `lps pull` (and so `lps promote`) skips ACF, forms and snippets, instead of failing, on a site without the plugin they need when the project has no directory for them.

## 0.30.0

### Minor Changes

- a1a5147: New `lps cpt` commands for custom post types declared as `cpt/<slug>.json` files: `push`, `pull`, `list` (every post type on the site and its source), `rm`, `diff` and `rollback`. `lps push` and `lps pull` include them, `lps validate` checks the file names and refuses arguments that would run code. Needs the matching plugin release.
- aa60465: Commands no longer remember an environment. Without `--env`, they target the project's `local` environment, or its only environment when it has just one. A project with several environments and no `local` one needs `--env` on every command. `lps project switch` now picks a project only, and `lps project list` tags the default environment with `[default]` instead of an arrow on the switched one (`isDefault` replaces `isCurrent` per environment in `--json`). An existing `config.json` keeps working: the `env` field of `currentProject` is ignored and dropped on the next write.
- 049d127: New `lps meta` commands for post meta keys declared as `meta/<post-type>.json` files: `push`, `pull`, `list` (every registered meta key per post type, and whether Loopress declares it), `rm`, `diff` and `rollback`. Values are never synced. `lps push`, `lps pull` and `lps validate` include them. Needs the matching plugin release.
- 22894f6: Breaking: the `lps seo` command group (`pull`, `push`, `list`, `diff`, `rollback`) is removed, along with its step in `lps pull`, `lps push` and `lps diff` and the `seoDir` key in `loopress.json`. Loopress versions configuration, never content: per-post SEO meta and redirects belong to the content editors manage in wp-admin, and most of that meta is data the SEO plugin generates itself. The site-wide SEO settings are one option row, tracked like any other option. To migrate, run `lps option add rank-math-options-titles` (Rank Math) or `lps option add wpseo_titles` (Yoast SEO), then delete the `seo/` folder and any `seoDir` key. `lps pull` and `lps push` warn while either is still there.
- 03d3da0: A successful push now tells the site it happened (once per `lps <resource> push`, never on a dry run), so the plugin's Overview tab can show what was pushed, when, and whether it changed since. An older plugin that doesn't know about it is ignored silently.
- cd4b340: New `lps role` commands for user roles declared as `roles/<slug>.json` files, and `lps pattern` commands for block patterns written as `patterns/<slug>.html` files (block markup under a `title`/`categories` header, registered as `loopress/<slug>`, Loopress Full only): `push`, `pull`, `list`, `rm`, `diff` and `rollback` for both. `lps push`, `lps pull` and `lps validate` include them, patterns pushed before templates and pages. Needs the matching plugin release.
- 66790cb: New `lps taxonomy` commands for taxonomies declared as `taxonomies/<slug>.json` files: `push`, `pull`, `list` (every taxonomy on the site, its source and the post types it attaches to), `rm`, `diff` and `rollback`. Terms are never synced. `lps push`, `lps pull` and `lps validate` include them. Needs the matching plugin release.
- 7139fd8: `lps theme template push` now also pushes the theme CSS, bundled with esbuild: `theme/css/style.css` (the entry, it `@import`s the rest of `theme/css/` in cascade order) becomes the Loopress child theme's `style.css`, loaded on every page, and each `theme/blocks/<namespace>/<block>.css` is loaded only on pages that render that block. Relative `url()` fonts and images are copied next to the CSS. The push warns about a block file named after no block registered on the site. New `cssDir` and `blockCssDir` keys in `loopress.json`, and `lps dev` watches both folders (`css`, `blocks`). Needs the matching plugin release.
- 5fdd7ee: Block templates and template parts now live under `theme/`, next to the Global Styles file: `theme/templates/` and `theme/parts/` by default instead of `templates/` and `parts/` at the project root. Everything `lps theme` manages sits in one directory. A project that keeps the old layout sets `templateDir: "templates"` and `partDir: "parts"` in `loopress.json`.

### Patch Changes

- 95d9f8c: `lps dev` runs a push once per batch when several changed types share it: saving a template and a stylesheet together (`templates`, `parts`, `css`, `blocks`) rewrites the child theme once instead of once per type.
- 3bbe20d: Error reports sent to Sentry no longer include HTTP headers, bodies, cookies, query params or stack frame variables, which Sentry 11 now collects by default.
- b87fa13: `lps project config` now removes any temporary administrator account left behind by an interrupted Loopress Full install (a killed process, a lost connection), and `lps doctor` reports one as a failed check. Only accounts matching both the `lps-temp-` username prefix and the `@lps-temp.invalid` email are touched.

## 0.29.0

### Minor Changes

- cc5ede1: Options that store a page ID (EDD's checkout pages in `edd_settings`, WooCommerce's `woocommerce_shop_page_id`...) can now be synced between environments. Declare them in the option file with `"refs": {"purchase_page": "page"}`, then `lps option pull` writes the page's path instead of its ID, and `lps option push` turns it back into the ID of that page on the target. A page missing on the target fails the push for that option with a clear message.
- cc5ede1: `lps plugin pull` no longer adds every plugin installed on the site. Plugins the project already tracks are refreshed, and the others are offered as a list to tick, unticked by default, so a pull from production doesn't bring its cache, security or backup plugins into the project. Without a terminal (`--yes`, `--json`, CI, the MCP server), only tracked plugins and those named with the new `--plugin <slug>` flag are written; the MCP `plugin_pull` tool takes them as `plugins`.
  
  Plugins under `require-dev` in `composer.json` are now installed on the `local` environment by `lps plugin push` and `lps composer push`, and still never on a remote site: use it for Query Monitor, or for a premium plugin's free edition while production runs the paid one.
- bee1b73: Breaking: everything theme related now lives under `lps theme`. `lps template push/list/diff` is now `lps theme template push/list/diff`, and the versions-only `lps theme push/pull` is now `lps theme version push/pull`. `lps theme push` now pushes the whole topic in order (versions, then templates and parts, then Global Styles), and `lps theme pull` pulls versions and Global Styles. `lps theme style push` accepts `--yes`. In the MCP server, `theme_push`/`theme_pull` now wrap the whole topic, the new `theme_version_push`/`theme_version_pull` keep the versions-only behavior, and the `template_*` tool names are unchanged. The `template` and `part` resource names for `lps diff --only/--skip` are unchanged.

### Patch Changes

- cc5ede1: A push's `--dry-run` now reads the target site, the same way `lps diff` does, instead of staying local. It used to announce ACF, SEO, forms or snippets as pushed on a site that would refuse them (plugin missing), and the real push then failed; the dry run now fails the same way. The MCP server's preview and pre-apply check, built on the dry run, benefit too. `lps push --dry-run` also says "would push" instead of "pushed".
- 426df4b: A refused WordPress or Loopress API request no longer ends its error with the raw `Caused by: HTTPError ... Code: ERR_NON_2XX_3XX_RESPONSE` lines: the server's own reason, already in the message, is now the last thing printed. `LPS_DEBUG=1` still shows the whole chain.
- 69ed247: `lps acf`, `lps seo`, `lps form`, `lps menu` and `lps theme style` `push`/`pull` now accept `--json`. The MCP server runs every command with `--json`, so `acf_push`, `acf_pull`, `seo_push`, `seo_pull`, `form_push`, `form_pull`, `menu_push`, `menu_pull`, `theme_styles_push` and `theme_styles_pull` always failed with "Nonexistent flag: --json". A test now checks that every command the MCP server can call supports `--json`.
- 69ed247: The MCP server now refuses a change to `production` even when `env` is omitted and `production` is the active environment. Before, only an explicit `env: "production"` was refused, so `hook_rm`, `api_rm`, a `*_rollback` or a `push` with `prune` could reach production without any human confirmation. A mutating tool called without `env` now resolves the active environment first and pins it, so the confirmed call also applies to the environment that was previewed, even if the active one is switched in between. `lps status --json` reports the resolved `environment` name for this.
- 69ed247: The examples of `lps snippet push`, `lps snippet pull`, `lps snippet publish` and `lps api publish` no longer show a `--path` flag that does not exist: the directory is a positional argument (`lps snippet push ./snippets`).
- b77aafe: `lps api remove` and `lps hook remove` are now aliases of `lps api rm` and `lps hook rm`, matching `lps app remove` and `lps option remove`. `rm` keeps working.
- e57f3a0: `lps init` no longer asks for a snippets directory or a list of feature directories. It writes only `projectId` and `rootDir`, every resource uses its default directory, and a custom name is a `<kind>Dir` key in `loopress.json`. The suggested next step is now `lps pull`.
- 426df4b: Template and part file names now accept `_`, like the post type and taxonomy slugs the template hierarchy embeds: `templates/taxonomy-download_tag.html` or `templates/single-my_type.html` no longer stop `lps theme template push`. Page file names keep their stricter rule.
- a3c5097: `lps project config`: "Authorize in my browser" works again. It was always rejected with "Rejected a cross-origin request to the login callback server", then fell back to manual entry. WordPress now redirects straight to the CLI on `127.0.0.1`, without going through `api.loopress.dev`, so the Application Password never transits through a Loopress server. This needs WordPress 7.0 or later: on an older site, detected from its public version tag, the command goes straight to manual entry and says why.

## 0.28.0

### Minor Changes

- cd9479d: `lps app push` now builds each app before pushing it: when `apps/<name>/package.json` has a `build` script, it runs with the app's package manager (from `packageManager`, else the nearest lockfile, else npm), on `--dry-run` too, so a forgotten rebuild no longer ships a stale `dist/` reported as "up to date". A failing build fails that app and uploads nothing. Pass `--no-build` (MCP: `noBuild`) when CI already built. Dependencies are never installed for you.
- 4d1c8af: Apps can now stop other sites from embedding their files: set `"crossOrigin": "same-origin"` (or `"same-site"`) in `loopress.app.json`, and on `lps app push` the plugin writes an `.htaccess` in the app's folder that sends `Cross-Origin-Resource-Policy` with every file. It overrides a site-wide `cross-origin` value set by a security plugin, and is removed when the setting is dropped. `lps app pull` keeps the setting, and `lps app push` warns when it was not applied (plugin too old, or an app `.htaccess` the site owner manages, which is left untouched). Apache and LiteSpeed only (nginx ignores `.htaccess`).
- 20a406c: Block templates and parts: `templates/<slug>.html` and `parts/<slug>.html` are written by `lps template push` as the files of a child theme of the active block theme, `<parent>-loopress`, the parent staying untouched. Any template of the hierarchy can be overridden, and a template with a `title`/`postTypes` header becomes a page template a static page picks with its `template` header (no header or footer part gives a bare page). Edits made in the Site Editor are never overwritten and show up as drift in `lps template diff` and `lps diff`. Part of `lps push` (before pages), `lps dev`, `lps init` and `lps validate`. MCP gains `template_push`, `template_list` and `template_diff`.
- b1c46ac: `lps plugin pull` and `lps theme pull` no longer stop when the project has a `composer.json`: they pin the live versions into its `require` as `wpackagist-plugin/<slug>` / `wpackagist-theme/<slug>` entries, leaving every other key untouched. A version constraint you wrote (`^9.4`) is kept, only exact pins move; packages in `require-dev`, provided by another package, or absent from WordPress.org (premium, custom) are skipped and listed in the output. `loopress.json` is not modified in that case. The file keeps its original indentation. If the WordPress.org check fails, the pull stops with the reason and leaves `composer.json` untouched.
  
  `loopress.json` now records whether each plugin is active: `lps plugin pull` writes an inactive plugin as `{"version": "1.7.2", "active": false}`, `lps plugin push` keeps it inactive (and deactivates it if it was switched on), and `lps plugin status` reports it as drift when it is active. A plain version string still means active, so existing files keep working. Before, a pull followed by a push activated every plugin that was inactive on the site.
  
  `lps plugin push` no longer stops on a project with a `composer.json`: it reads the `wpackagist-plugin/*` entries, pushes the whole file (themes and libraries included) and keeps its safety around the file swap, but activates nothing unless `--activate` is passed. `lps push` then skips `composer push` so Composer runs once. Composer constraints like `^9.4` are no longer reported as version drift.
- 61350a3: Breaking: `lps theme-styles pull/push/diff/rollback` is now `lps theme style pull/push/diff/rollback`, grouped with the other theme commands. The `theme-styles` resource name for `lps diff --only/--skip` and the MCP tool names (`theme_styles_*`) are unchanged, and existing rollback snapshots still work.

### Patch Changes

- 4d1c8af: `lps app pull` no longer overwrites an existing `loopress.app.json`: files go into its `assetsDir` and its `entry` is kept, so an app with a custom build folder or an explicit entry can still be pushed after a pull. The `.htaccess` files Loopress writes under `wp-content/loopress/` (`apps/`, `vendor/`) are now updated when a new plugin version changes them (for example the `nosniff` header on apps), instead of only being written once. The rewrite is atomic (temp file + rename), so a request never sees half-written rules. A file whose first `# Loopress:` line was removed is left alone.
- eb417c3: `lps promote <from> <to> --dry-run` now previews what `<from>` would really push: it pulls `<from>` into a throwaway copy of the project and dry-runs the push from there, instead of previewing your current local files. App password auto-rotation is skipped in CI (the runner can't persist the new password, so rotating would revoke the one stored in the CI secret), with a warning to run `lps project rotate` where the config lives. A 403 with an empty body now shows the underlying error instead of ending on a bare colon.

## 0.27.0

### Minor Changes

- d043549: `lps api push` refuses a root `api/index.php` before any network call, with a message pointing to a named or nested file (`orders/index.php` is the `/orders` route). `lps page push` says when a pushed `pages/home.html` became, or stopped being, the site's front page.
- bb32133: The CLI now requires Node.js 22 or later (previously declared as 18+, but `lps validate` already relied on Node 20.12+ APIs). Node 22 is the oldest release line still receiving security fixes.

### Patch Changes

- 1cd51fc: `lps api push` now follows a symlink to a route file instead of silently skipping it ("Found 0 route files to push"). Broken symlinks are still ignored.
- bb32133: `lps dev` now also watches `hooks/` and pushes hook files on change. A request the Loopress plugin refuses on purpose with a 403 (for example reading a secret-looking option) now shows the plugin's own reason instead of "Authentication failed, check your credentials", and HTML entities in server messages (`&quot;`) are decoded. Errors from the Loopress cloud API now show the API's own message (validation errors included) instead of a generic "Request failed with status code 400".
  
  `lps validate` now checks JSON files at any depth (ACF's `acf/<type>/`, SEO's `post-meta/` and `redirects/` were silently skipped before), tracked option files (a missing `name`, `autoload` or `value` is reported), and the theme styles directory.
  
  `lps plugin add` and `lps theme add` support `--json`, and the MCP server gets matching `plugin_add` and `theme_add` tools (local `loopress.json` edit only).
  
  Rollback snapshots (`.loopress/snapshots/`, inside your project) hold the environment's full remote state; the `.loopress/` directory now writes its own `.gitignore` so they are never committed by accident.
  
  `lps push`, `lps pull` and `lps promote` with `--json` now print a single valid JSON document: the progress output of the resource commands they run goes to stderr instead of polluting stdout, which broke the MCP `push_all`, `pull_all` and `project_promote` tools. A failed aggregate run now lists each failed resource and its reason.
- e042cde: Fix the MCP server on Windows: every tool failed with `ENOENT` because it spawned `lps` without a shell, and Windows installs it as `lps.cmd`, which Node refuses to run directly. The server now starts the installed CLI's `bin/run.js` with its own Node, falling back to `lps` on `PATH` through `tinyexec`, which also works on Windows. `LPS_BIN` also accepts a `.js` file. `@loopress/cli` now exports its `package.json`, and the MCP server now declares Node 22 or later, like the CLI.
  
  `lps init` now adds `* text=auto eol=lf` to `.gitattributes`, so a checkout on Windows (CRLF by default) keeps the same bytes as what `pull` writes.

## 0.26.0

### Minor Changes

- b60df46: Adds `lps page push [SLUG]`, `lps page list` and `lps page diff` for static HTML pages (`pages/<slug>.html`, `pageDir` in `loopress.json`), with an optional `<!-- title: ... / status: draft|publish -->` header. Pages are part of `lps push`, `lps diff --only page`, `lps dev` and `lps init`, and are checked by `lps validate`. The MCP server gets matching `page_push`, `page_list` and `page_diff` tools, and a CLI command that exits non-zero with a regular JSON payload (a diff reporting drift) is now returned as a result instead of an error. Requires Loopress Full.

## 0.25.0

### Minor Changes

- c15b4b9: Makes `api push` and `hook push` atomic (#236). Previously, `pushFile()` sent one independent HTTP PUT per file: a push of N files that failed partway through (network error, a stale `expectedRevision`, a class collision, a syntax error on file K) left files `1..K-1` already live on the site and `K..N` untouched, a mixed state discoverable only after the fact via `lps diff`.
  
  `AbstractFilesDirectory` gains a batch staging API (`beginBatch`/`stageWrite`/`stageDelete`/`commitBatch`/`abortBatch`): a batch stages into an inactive sibling directory seeded with a copy of every currently live file, and `commitBatch()` swaps it into place with a directory `rename()`, atomic on the filesystems WordPress actually runs on. `AbstractFilesController` gains a `POST {routePath}/batch` endpoint that validates and stages every file (and every `--prune`d filename) of one push, and only calls `commitBatch()` once every single one has succeeded; any failure aborts the batch and leaves the live directory completely untouched.
  
  `api push`/`hook push` now send one batch request instead of N sequential PUTs, folding `--prune` into the same atomic swap rather than a separate round of DELETEs after the fact. The single-file `PUT`/`DELETE` endpoints are unchanged, still used by `lps <resource> rm` and any direct API integration.
- 3ec619c: `lps doctor` now supports `--json`, returning a structured `{project, environment, url, checks, ok, pluginVersion}` result instead of throwing on failure (its human-readable output and exit code are unchanged).
  
  The MCP server gains three read-only tools that were missing from CLI parity: `project_diff` (drift between local files and an environment, or between two environments), `project_doctor` (connectivity, plugin and credential diagnostics), and `validate_local` (checks local tracked files without contacting WordPress).
- 1607fc5: Adds a `menu` resource for syncing WordPress navigation menus and menu locations. The plugin exposes `loopress/v1/menus` and `loopress/v1/menu-locations` REST endpoints, resolving menu items by identity (post type/taxonomy + slug) rather than raw object ids so they remain portable between environments. The CLI gains `lps menu list/pull/push/diff`, wired into `lps push`/`lps pull`/`lps diff`/`lps init` and local file validation, and the MCP server gains matching `menu_push`/`menu_pull`/`menu_list` tools.
- 10d18ec: `lps push`, `lps pull`, and `lps promote` now support `--json` (each returns a structured per-resource result instead of erroring with "Nonexistent flag: --json"). This was a real bug in the MCP server's `push_all` and `pull_all` tools, which always shell out with `--json` and so always failed.
  
  The MCP server also gains `project_promote`, the tool for `lps promote` that CLI parity was missing.
- ce19505: Adds `lps <resource> rollback` for the 9 resource-state-backed resources (snippet, form, acf, api, hook, seo, menu, option, theme-styles). `lps <resource> push` now writes a snapshot of the environment's state (before and about-to-be-pushed) to a local, gitignored cache (`.loopress/snapshots/<resource>/`, capped at the last 10 per resource) right before every real push. `lps <resource> rollback` restores the most recent snapshot (or `--to <id>`), `--list` shows what's available. It refuses to overwrite a change made to the environment since the original push unless explicitly confirmed (interactive prompt, or `--yes`), the same shape as the production-push guard. No WordPress-side capability is required: restoring materializes the archived state into the resource's own local file layout, then delegates to the existing push command.
  
  The MCP server gains a matching `<resource>_rollback` tool per resource, following the existing confirmToken handshake (`list: true` bypasses it as a plain read).
- 4432466: New `lps theme-styles pull/push/diff` command group syncs the active block theme's Global Styles customizations (Site Editor > Styles: colors, typography, spacing) as a local `theme/<stylesheet>-global-styles.json` file, reusing WordPress core's own `wp/v2/themes` and `wp/v2/global-styles/<id>` REST endpoints (no new PHP controller needed). Classic (non-block) themes fail the command clearly instead of syncing nothing silently. This resource is included automatically in `lps diff`, but deliberately left out of the aggregate `lps push`/`lps pull` (like `lps theme`), so a classic-theme site's routine sync isn't broken by this opt-in feature.
  
  The MCP server gains matching `theme_styles_pull` and `theme_styles_push` tools, and `project_diff` now covers `theme-styles` too.

### Patch Changes

- 6f5bc6b: Extends #234's conditional write to the `acf` resource: `lps acf push` now closes the WordPress-side race a write can still land in for field groups, post types, taxonomies, and options pages, the same way it was already closed for `option` in #235.
  
  `GET /acf/{type}/{key}` now returns a `revision` (a content hash of the exported object, excluding fields ACF itself computes such as `modified`). `acf push` reads it right before writing each object, and sends it back as `expectedRevision`; `POST /acf/{type}` refuses the write (412) if the object's revision no longer matches, instead of silently overwriting whatever changed it in between. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero. The remaining 7 resource-state-backed resources (snippet, form, api, hook, seo, menu, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- d2be612: Extends #234's conditional-write pattern (introduced for `option` in #235) to the two file-based resources, `api` and `hook`, which share the same `AbstractFilesController`/`AbstractFilesDirectory` base classes.
  
  `GET /api-files` and `GET /hook-files` now return a `revision` (a content hash) per file, and `PUT` returns one too on a successful push. `api push` and `hook push` compute each file's expected revision from the remote listing already read for the push's own rollback snapshot, no extra network round trip, and send it back as `expectedRevision`; the server refuses the write (412) if the file's revision no longer matches, instead of silently overwriting whatever changed it in between. A file with no remote counterpart yet (a first push) has nothing to condition on, so it falls back to today's unconditional create. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero.
  
  The remaining 6 resource-state-backed resources (snippet, form, acf, seo, menu, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- 9bd5f61: Extends #234's conditional write to `form`: `lps form push` now closes the same WordPress-side race that `option push` already closed.
  
  `GET /forms/{id}` (and the create/update responses) now return a `revision` (a content hash of the form's canonical state as reported by whichever form plugin is currently active, minus its `id` and its own save-bookkeeping fields). `form push` reads it right before writing each existing form, and sends it back as `expectedRevision`; `PUT /forms/{id}` refuses the write (412) if the form's revision no longer matches, instead of silently overwriting whatever changed it in between. A form with no local id yet (a first push) has nothing to condition on, so it falls back to today's unconditional create, same as `option push`. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero. The remaining resource-state-backed resources (snippet, acf, api, hook, seo, menu, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- 1d05edd: Continues #234's rollout: `lps menu push` now closes the same WordPress-side race that `option push` closed in #235, this time for the `menu` resource.
  
  `GET /menus/{slug}` (and the upsert response) now return a `revision` (a content hash of the menu's `name` and `items`). `menu push` reads it right before pushing each menu, and sends it back as `expectedRevision`; `POST /menus` refuses the write (412) if the menu's revision no longer matches, instead of silently overwriting whatever changed it in between. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero. A menu that doesn't exist remotely yet has nothing to condition on, so a first push is unchanged. The other 7 resource-state-backed resources (snippet, form, acf, api, hook, seo, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- bc2359c: Proof of concept for #234: `lps option push` now closes the WordPress-side race a write can still land in, on the one resource this lands on first (`option`).
  
  `GET /options/{name}` now returns a `revision` (a content hash of the value). `option push` reads it right before writing each option, and sends it back as `expectedRevision`; `PUT /options/{name}` refuses the write (412) if the option's revision no longer matches, instead of silently overwriting whatever changed it in between. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap: it shrinks the window down to this one request's own execution time, not to zero. The other 8 resource-state-backed resources (snippet, form, acf, api, hook, seo, menu, theme-styles) aren't covered yet, tracked in #234 as the remaining rollout.
- e4f4b0d: Fixes `lps plugin push` never activating a plugin it just installed for the first time (`plugin add` followed by `push`), even though the site ends up with the plugin present but inactive. `diffPlugins()` only ever routed a not-yet-installed plugin through `toInstall`, and `push` only activated `toActivate` plus whatever it defensively deactivated for a file swap, never `toInstall`. `push` now re-reads the site's plugin list after a successful Composer sync to resolve the newly installed plugins' WordPress core ids, and activates them alongside everything else.
- e4f4b0d: Fixes the non-interactive drift error from `lps <resource> rollback` mentioning "without --dry-run/--yes to leave it as is", advice that can never apply in that branch since it is only reached once `--dry-run` is already known to be false. The message now only mentions the `--yes` option that actually resolves it.
- 2e05f74: Closes the same race for `seo` that PR #235 closed for `option` (#234): `lps seo push` now conditions its writes on the active SEO plugin's (RankMath or Yoast) state at read time, instead of silently overwriting a change a different actor made on WordPress in between.
  
  `GET /seo/settings` now returns `{revision, settings}` (a content hash of the settings, wrapped so the hash never gets written back into wp_options as if it were a real Titles & Meta field), and `GET /seo/post-meta/{type}/{slug}` now includes a `revision` alongside `meta`, `slug`, and `title` (a content hash of that post's provider-prefixed SEO meta as a whole, since a write replaces the whole set, not just the keys a particular push happens to mention). `seo push` reads the relevant revision right before writing each settings file or post-meta file, and sends it back as `expectedRevision`; `PUT /seo/settings` and `POST /seo/post-meta/{type}` refuse the write (412) if the revision no longer matches, the same optimistic-concurrency check `option` uses. The revision is bookkeeping, never persisted to local files: `settings.json` and post-meta files on disk are unchanged in shape.
  
  The remaining resources tracked in #234 (snippet, form, acf, api, hook, menu, theme-styles) aren't covered yet.
- f1e8e61: Closes the WordPress-side race `lps snippet push` could still land in (#234), extending the conditional write introduced for `option` to the `snippet` resource.
  
  `GET /snippets/{id}` (and the `create`/`update` responses) now return a `revision`, a content hash of every field an update can change (code, active state, location, priority, and the rest). `snippet push` reads it right before writing each already-known snippet, and sends it back as `expectedRevision`; `PUT /snippets/{id}` refuses the write (412) if the snippet's revision no longer matches, instead of silently overwriting whatever changed it in between. A first push (no known remote id yet) is unaffected, it still falls through to a plain create. This is optimistic concurrency control within a single request, not a database-level atomic compare-and-swap. The remaining resource-state-backed resources (form, acf, api, hook, seo, menu, theme-styles) aren't covered yet, tracked in #234.
- e4f4b0d: Fixes `lps option add`, `lps menu pull`, and `lps form pull` writing server-only bookkeeping fields (`revision`, and `warnings` for menus) into the local tracked files, despite the documented "never persisted locally" contract on `RemoteOption.revision`/`Menu.revision`/`Menu.warnings`/`RemoteForm.revision`. Each command now writes only the fields that belong to the tracked configuration.

## 0.24.1

### Patch Changes

- 406eae1: `lps composer push` now reflects that the server resolves `composer.json` itself and never installs from the uploaded `composer.lock`. When the server's resolution moves a version your local lock had pinned, the command prints the drift and tells you to run `lps composer pull`. The `--json` output gains a `lockDrift` array. The MCP `composer_push` tool description is updated to match.
- b28d36c: `lps api pull` / `lps hook pull` now skip a file the server declined to return (e.g. one over the new size limit): they print a warning and leave any local copy untouched, instead of overwriting it with nothing. `lps api list` / `lps hook list` show the server's reason next to such a file.
- d198555: Add `lps api rm <slug>` / `lps hook rm <slug>` to delete one route or hook file from WordPress (confirmation prompt, `--yes` for CI, `--dry-run`), and `lps api push --prune` / `lps hook push --prune` to delete server-side files with no local counterpart after a push.
  
  `--prune` and `rm` both refuse to delete in a non-interactive shell without `--yes`: unlike `pull`'s local cleanup, a pruned file on the server is not recoverable from the repo. The MCP server gains matching `api_rm` / `hook_rm` tools and a `prune` option on `api_push` / `hook_push`, both behind the confirm-token handshake.
- 69bdc0c: `lps api push` now warns for each pushed route that runs with no authentication (`#[Permission(public: true)]`), and `lps api list` badges those routes `[PUBLIC]` (with a trailing warning). `lps api list --json` includes `"public"` per route. The MCP `api_list` tool exposes the same field.
- de7f283: `lps option add` now defaults `readonly: true` for the behaviour-changing core options the server refuses to write (`default_role`, `users_can_register`, `mailserver_*`, `uninstall_plugins`, `initial_db_version`), alongside the ones that were already read-only by default (`siteurl`, `home`, `cron`, ...). `lps option push` skips read-only options, so tracking one of these for `diff` visibility no longer leads to a `403` on push.
- b43b2c7: `lps form push` and `lps seo push` gain opt-in flags for the sync operations the server now gates:
  
  - `lps form push --allow-notifications` also pushes each form's notification and confirmation settings (off by default, so a stray push cannot redirect submissions).
  - `lps seo push --allow-external-redirects` permits pushing a redirect whose target is on another site (rejected by default).
  
  The MCP `seo_push` tool gains `allowExternalRedirects`. `form_push` via MCP always uses the safe default (notifications preserved); the opt-in is CLI-only by design.
- a52c231: Security: harden the `lps login` / `lps project config` browser authorization flow (F24, F25).
  
  - The loopback callback server now generates a 32-byte `state`, threads it through the authorization URL, and requires it back (constant-time compare) on any request that carries credentials. A local process or a web page open during the wait can no longer POST forged credentials into `config.json` / `auth.json`.
  - The server also enforces an `Origin` allowlist (`https://api.loopress.dev` for site auth, `https://console.loopress.dev` for console login) and shuts down on the first callback-shaped request, valid or not, instead of staying open for the whole 5 minute window.
  - `authorizeWithBrowser` no longer reads the Application Password or username from the URL query string, only from the relay's form POST body, so they can no longer land in shell history, proxy logs or the browser address bar.
  
  No API or console change is required: both relays copy the callback URL, and its `state`, through verbatim.
- c2fb026: Security: strip WordPress site URLs and server response bodies from CLI crash reports (F26).
  
  A failed WordPress request throws an `Error` whose message is built by `formatWpError`: it
  carries the full request URL and, for a 4xx/5xx, the server's raw response body appended after a
  newline (a Composer trace, a WordPress fatal, absolute server paths, package URLs). `finally.ts`
  passed that straight to `Sentry.captureException`.
  
  A `beforeSend` scrubber now runs on every event: it keeps the first line of each exception
  message (the "which endpoint, which status" summary), blanks the site host while keeping the
  `/wp-json/...` REST path, drops everything after the first line, and removes any request
  context. Chained `cause` errors are covered too. The terminal still prints the full, unmodified
  message.

## 0.24.0

### Minor Changes

- 755b390: Added `hooks/`, a new resource for declaring WordPress actions, filters, and scheduled (cron) tasks as plain PHP files, deployed with `lps hook push`/`pull`/`list` (and `lps push`/`pull`/`diff`, `hook_push`/`hook_pull`/`hook_list` MCP tools). One file, one class, public methods attributed with `#[Action(hook, priority, acceptedArgs)]`, `#[Filter(hook, priority, acceptedArgs)]`, or `#[Cron(recurrence, hook?)]` bind straight to `add_action()`/`add_filter()`/WP-Cron (a `#[Cron]` job is just an action bound to a schedule instead of an existing WordPress event). Unlike a REST route, a bound hook runs unconditionally for every visitor with no permission check of its own, so every callback is wrapped to catch and log rather than propagate; a filter additionally fails open, returning the original value on a throw. Loopress Full only, same as custom API routes.
- 0ec5ebe: Add `lps diff`: show what differs between your local tracked files and a WordPress environment, or between two environments with `--against`. Covers snippets, forms, ACF, API routes, SEO, and Composer, comparing the normalized representation each resource round-trips (so serialization quirks like key order or a re-added `<?php` tag never show up as drift). Prints a git-style summary (`+` local-only, `-` remote-only, `~` changed, with a per-field list for objects and a line diff for file contents) and exits non-zero when anything differs, so it doubles as a CI drift gate. Plugins and themes keep their existing `lps plugin status` / `lps theme status`.
- ad89acb: Add per-resource diff commands, scoping flags, and harden `lps diff` for CI use.
  
  - `lps snippet diff`, `lps form diff`, `lps acf diff`, `lps api diff`, `lps seo diff`: run the same normalized comparison as `lps diff` for a single resource, accept the resource's `[PATH]` override, and support `--env` / `--against` / `--json`.
  - `lps diff` gains `--only <resource>...` and `--skip <resource>...` to narrow the run (a project that only tracks some resource types can stop the rest showing as drift).
  - Form and ACF comparisons now ignore server-rewritten save timestamps (`modified`, `modified_gmt`), the same way redirect `hits` is already ignored, so a diff between two independently-configured environments reports real differences only.
  - Exit code is now 0 in sync, 1 on drift, 2 when a resource could not be compared (a fetch failure no longer looks like "no drift" to a CI gate). `--json` change entries now carry a structured `fields` list for object resources. Resources are compared concurrently. A `[PATH]` argument combined with `--against` is rejected rather than silently ignored.
- f0fe762: Added `options/`, a new resource for tracking individual WordPress options (`wp_options` rows) directly, agnostic of which plugin owns them: no adapter to write, unlike `seo/` which has to know Yoast's vs RankMath's option names and shape. `lps option list` shows every option name and autoload flag on the site (never values, so browsing stays cheap and never leaks a value by accident), `lps option add <name>` starts tracking one as a local file, and `lps option pull`/`push`/`diff`/`remove` work the tracked set from there (`push` is upsert-only, it never deletes an untracked option). Two safety rails: `active_plugins`/`template`/`stylesheet` are refused outright (already owned by the `plugin`/`theme` resources), and environment-owned or WordPress-generated options (`siteurl`, `home`, `db_version`, `cron`, `rewrite_rules`, `WPLANG`) default to `"readonly": true` in their local file, tracked and diffable but skipped by `push` unless explicitly overridden. Mirrored as `option_push`/`option_pull`/`option_list`/`option_add`/`option_remove` MCP tools.
- 6b0fda3: **Breaking:** removed the `page` resource. `lps page pull`/`push`/`list`/`diff`, the `page_pull`/`page_push`/`page_list` MCP tools, the `pageDir` setting in `loopress.json`, and the `pages` entry for `lps dev` / `lps diff --only` are all gone. `lps push`/`pull` no longer touch pages. WordPress pages are core content editable in wp-admin or over `wp/v2/pages` directly; keep them under version control with a general-purpose WP-CLI export if needed.

## 0.23.0

### Minor Changes

- d811b3f: Add `lps app push [name]`, `lps app pull [path]`, `lps app list` and `lps app remove <name>` for syncing built single-page app bundles between a local `apps/<name>/` directory (a `loopress.app.json` plus a built `dist/`) and WordPress. `push` builds a sha256 manifest of `dist/`, asks the site which files it already has, uploads only the differences, then commits the new build in one step; the front end keeps serving the old build until that commit lands. `pull` writes each committed app back to `apps/<name>/dist/` and removes local app directories that no longer exist remotely (confirmed in a terminal, reported in CI). Adds an `appsDir` key to `loopress.json` and an "apps" entry to `lps init`.
  
  New MCP tools mirror the commands: `app_push`, `app_pull`, `app_list`, `app_remove` (`app_push`/`app_remove` use the dry-run/confirmToken handshake).
  
  This is a Loopress Full plugin feature; the CLI and MCP surface is edition-agnostic.
- dfb33a3: Pin WordPress.org plugin and theme versions through a lockfile, installed on the site with Composer + WPackagist.
  
  `loopress.json` `plugins` (and the new `themes` key) now take an **exact version** or `"latest"`, instead of always `"latest"`. `lps plugin push` no longer calls WordPress's core `wp/v2/plugins` endpoint (which only installs the current release); it sends an intent to the site, where Loopress Full renders a plugin-owned `composer.json` and runs Composer against the WPackagist repository, landing plugins in `wp-content/plugins/` at the pinned version, with no SSH and no `composer.json` in your repo.
  
  - `lps plugin pull` / `lps theme pull` now pin every plugin/theme to the version running on the site.
  - `lps plugin add --version <v>` pins an exact version; `lps theme add` mirrors it.
  - New `lps plugin push` flags: `--force` (allow downgrades, and take over a plugin installed by hand, replacing its files) and `--prune` (deactivate active plugins absent from `loopress.json`). Removing an entry from `loopress.json` uninstalls the plugin on the next push (shown in the plan, confirmed).
  - New `lps plugin status` / `lps theme status`: report drift (missing, wrong version, inactive, untracked) and exit non-zero for CI.
  - New `lps plugin audit`: check pinned plugins against a WordPress vulnerability database (wpvulnerability.net) and the WordPress.org plugin API for health signals.
  - New `lps theme` command group (`add`, `pull`, `push`, `status`). Loopress manages installed theme versions only, it never switches the active theme.
  - When a repo has a `composer.json` (from `lps composer init`), it is authoritative for plugins/themes and the `plugin`/`theme` commands defer to `lps composer`. `lps composer push` now sends an intent (libraries + WPackagist plugins/themes) instead of a verbatim `composer.json`; the plugin owns the file's shape.
  
  New MCP tools: `plugin_status`, `plugin_audit`, `theme_push`, `theme_pull`, `theme_status`. `plugin_push` gains `force` and `prune`.
  
  Limits: WordPress.org plugins/themes only (premium plugins are tracked but never touched); a downgrade replaces files only and does not undo database migrations; multisite is not supported.
  
  This relies on a Loopress Full plugin feature; see the companion changeset there.

### Patch Changes

- b3e9d88: Fix `lps plugin pull` recording the wrong slug for a single-file plugin whose WordPress.org slug differs from its bare file id (e.g. Hello Dolly: `hello.php` has slug `hello-dolly`, not `hello`). The wrong slug made a later `lps plugin push --force` fail atomically with a Composer "could not be found" error instead of installing anything. The slug is now read from the plugin's `Plugin URI` header when it points to a wordpress.org listing, falling back to the bare file id otherwise.

## 0.22.0

### Minor Changes

- 1c3e617: Add `lps promote <from> <to>`, which copies every tracked resource from one environment to another by running `lps pull` from `<from>` then `lps push` to `<to>` in one step. It confirms once up front (local tracked files are overwritten with `<from>` in the process, and the prompt calls out production targets), forwards `--dry-run` to both halves, and stops before pushing if the pull fails.
- 14874f8: Add `lps pull`, a top-level command that pulls plugins, composer dependencies, ACF, API routes, forms, pages, SEO, and snippets from WordPress in one run instead of calling each resource's `pull` command separately. It's the counterpart of `lps push`. `composer` is pulled before `plugins` so plugin detection sees the fresh `composer.json`, and `--yes` is forwarded only to the resource pulls that prompt before deleting orphaned local files.
- 672395e: Add `lps push`, a top-level command that pushes plugins, composer dependencies, ACF, API routes, forms, pages, SEO, and snippets to WordPress in one run instead of calling each resource's `push` command separately. Production pushes are confirmed once up front rather than once per resource.
- 74cb1ab: Add `lps validate`, an offline check that the local tracked files are push-ready: every resource JSON parses and is an object, snippet sidecars use a known `type` and an integer `id`, API route files are non-empty, `loopress.json` points at a configured project, and `composer.json` is well formed. It contacts nothing, prints one line per problem, exits non-zero when any is found, and supports `--json`. Handy as a pre-commit or CI gate before `lps push`.
- 50fae55: `lps project list` now supports `--json`, like every other `list` command.
- 3bfe6a8: `lps acf list`, `lps form list`, and `lps seo list` now use the same `--json` mechanism as every other command instead of a one-off `-j`/`--json` flag. **Breaking**: the `-j` short flag is removed from these three commands, use `--json` instead.

### Patch Changes

- b2fcf46: Internal refactoring: extract a shared `pullDirectory` helper for the write-then-reconcile-orphans loop duplicated across `acf`/`api`/`form`/`page`/`seo`/`snippet` pull commands, and a shared `guardProductionPush` helper for the production-push confirmation duplicated between `PushCommand` and the top-level `lps push`. No visible behavior change.
- cb993db: Internal refactoring: extract shared helpers for the id-based PUT-then-create-on-404 push dance (`form`, `page`, `seo` redirects, `snippet`), the Listr push-task loop, ENOENT-tolerant directory listing, and count pluralization, previously duplicated across each resource's `push`/`pull` command. No visible behavior change.

## 0.21.0

### Minor Changes

- 182ae2a: `api/` route files can now use a bracketed segment, `[order_id]`, anywhere in their path (e.g. `api/invoice-pdf/[order_id].php`, `api/orders/[order_id]/items/[item_id].php`) to capture a dynamic value into `$request->get_param(...)`, the same convention as Astro/Next.js dynamic routes, without a catch-all segment. The segment name must start with a letter or underscore (it becomes a PHP identifier internally). The generated class name PascalCases each path segment and joins them with `_` (`InvoicePdf_OrderId`, not `InvoicePdfOrderId`), so two differently nested files can never collide on the same class name.

  `lps api push`/`pull`/`list` now support route files nested in subdirectories, needed for the above. **Internal, breaking**: the upload endpoint (`PUT loopress/v1/api-files`) now takes `filename` as a body field instead of a URL path segment (avoids depending on how a given host handles a percent-encoded slash in a URL), so the CLI and the WordPress plugin must be upgraded together, an old CLI against a new plugin (or the reverse) will fail to push.

- c365613: Add `lps dev`, which watches snippets, pages, API routes, and the plugin manifest, pushing each change to the `local` environment automatically. Supports `--only`/`--skip` to limit which resource types are watched.
- 421a1e8: `--json` now works consistently across `snippet`/`page`/`api`/`plugin`/`composer` push/pull/list and `status`: each command returns a structured result (shape documented per command) instead of the interactive progress UI, and errors come through as `{error: {message, name}}` with a non-zero exit code. `snippet list`/`page list`/`api list` previously had their own one-off `--json`/`-j` flag; they now use the same oclif mechanism as everything else. First step towards a `@loopress/mcp` server that wraps `lps` instead of duplicating its logic, see `obsidian/Product/Loopress MCP.md`.

### Patch Changes

- 67a932e: `lps api push` now rejects a file missing `declare(strict_types=1);` (or containing it more than once) before making any network call, mirroring the server's own check instead of failing only after the round-trip.
- 182ae2a: `lps api push`'s server-side PHP syntax check now distinguishes "verified, no error" from "couldn't verify here" (`exec()` disabled, common on managed hosts, or another local condition preventing the check from running), instead of treating both as silent success. The CLI now reports when the check was skipped for the second case instead of staying indistinguishable from a fully verified push.

## 0.20.1

### Patch Changes

- 6091e29: Bug fixes from the QA backlog (5th pass), lot 1:

  - `lps doctor` and `lps project config` now detect Application Passwords being disabled on the target site by reading the `wp-json/` index instead of probing `wp-admin/authorize-application.php`, which sits behind the admin login wall and never reached the check that would report the feature disabled.
  - `lps page push` can now recreate a page whose local id no longer exists on the site (deleted, or pushed to a site where that id never existed): the fallback create no longer sends the stale id, which WordPress core previously rejected with "Cannot create existing post".
  - Server error messages are no longer hidden on a 404: a legitimate applicative 404 from a Loopress controller (e.g. `lps composer pull` on a site with no `composer.lock` pushed yet) now shows the real server message instead of a generic "is the plugin installed?" one, and `lps composer pull` treats that specific case as "no lock yet" and writes `composer.json` alone instead of failing.

## 0.20.0

### Minor Changes

- 886fa43: Add `lps page pull`, `lps page push`, and `lps page list` to sync WordPress pages as files in Git. Talks directly to WordPress core's own REST API (`wp/v2/pages`), no Loopress plugin required. Each page is a pair of files: `<id>-<slug>.html` for the raw Gutenberg block content, a real file you can open and edit directly, and `<id>-<slug>.json` for everything else (title, slug, status, parent, menu_order, template, meta, excerpt...), filtered down to only the fields WordPress actually accepts back on write so readonly/computed noise that changes on every edit regardless of actual content (`_links`, `guid`, `modified`) doesn't produce a diff on every pull. `parent` round-trips as the source site's raw page id and isn't remapped across environments.
- 9bbd03f: `lps project config` now detects when Loopress Full isn't installed on the target site and offers to install it automatically. Since Loopress Full is never distributed on wordpress.org and normally requires a manual zip upload in wp-admin, this closes that gap: after confirming, the CLI downloads the latest release, creates a temporary administrator account (the only way to get plugin-install rights from an application password), drives the wp-admin upload flow headlessly to install and activate the plugin, then removes the temporary account. If the automated install fails for any reason, the temporary account is still cleaned up and the CLI falls back to printing the downloaded zip's local path plus the direct upload URL so the install can be finished by hand.
- 9a0bb9d: Add `lps project rotate` to replace the WordPress application password for the current (or `--env`) environment: it creates a new one, verifies it authenticates on its own, then revokes the old one, never the other way around, so a bad new credential can't lock you out. Every other command now also does this silently in the background once the stored credential is older than 90 days: best-effort, skipped during `--dry-run`, and a failed attempt (site unreachable) just retries on the next run instead of blocking the current command.

## 0.19.0

### Minor Changes

- 7fa0350: Explicit environment targeting and safer destructive operations (CLI backlog lot 3)

  - New `--env <name>` flag on every project-aware command: targets an environment by name for a single run, taking priority over `lps project switch`, with an error listing the available environments when the name does not exist. `lps status --env <name>` previews what would be targeted.
  - New `--yes` (`-y`) flag on commands that ask for confirmation.
  - Production guard: push commands targeting an environment named `production` now ask for confirmation in a terminal, and require `--yes` in non-interactive runs.
  - Pull commands now list local files that would be deleted (because they no longer exist on WordPress) and ask before removing them. `--yes` skips the question; without a TTY the previous behavior (remove and warn) is kept so existing scripts do not break.
  - The CLI never hangs on a prompt in CI: confirmations take their default answer and log it, and commands that require interactive input (`lps init`, `lps project config`) fail immediately with instructions.

- 01300ca: Diagnostics and onboarding (CLI backlog lot 4)

  - New `lps doctor` command: checks that the site is reachable, the Loopress plugin installed, and the credentials valid, each with a corrective action, and shows the plugin version when exposed. Exits non-zero when a check fails, so it can guard a CI deploy.
  - `lps init` now offers to run `lps project config` inline when no project is configured yet, proposes the other feature directories (ACF, SEO, Forms, custom API routes) via an optional multi-select, and ends with a summary of everything configured plus the next useful command.
  - The CLI now warns when a newer version is available (background npm check, at most once a day, never blocking), pointing to the npm update command.

### Patch Changes

- 827af5b: `lps api push` now rejects a route file whose name contains characters outside `[a-z0-9-]` (e.g. uppercase letters, underscores) with a clear "Invalid filename" error before attempting the push. Previously the request reached WordPress, whose REST router matches the filename against the same allowlist and returned a generic 404 that the CLI reported as "Is the required plugin installed and up to date on the site?", a misleading message for what was actually an invalid filename.
- d529f5e: Timeouts and dependency cleanup (CLI backlog lot 1)

  - Calls to the Loopress cloud API now time out after 30s with an actionable error message instead of hanging indefinitely.
  - `lps composer push` waits up to 10 minutes for the server-side `composer install` instead of failing after 30s, shows a wait message, and explains on a real timeout that the install may still be running on the server.
  - Removed unused dependencies: `@oclif/plugin-plugins` and `@oclif/test`.

- adc5b73: Internal refactoring, shared helpers (CLI backlog lot 2). No visible behavior change.

  - One shared orphan-file detection used by the five pull commands (acf, api, form, seo, snippet).
  - One shared directory loader (per-file parse and validation, corrupted files skipped with a warning, missing directory means empty) used by acf push and api push.
  - PushCommand now carries failedCount and the Listr task failure reporting used by the six push commands.
  - Single API_URL definition, shared toSlug() helper, snippet and seo file-format functions moved to utils/.

- 5658d6c: Fix three bugs found during manual QA. Pushing a snippet with a location unsupported by the active provider (WPCode) used to create the snippet anyway with the location silently defaulted, while still reporting failure to the CLI; since the CLI never learned the resulting id, retrying the push (the natural reaction to a reported failure) created another duplicate snippet each time. `WPCodeSnippetProvider` now validates the location before any write, so an invalid location is rejected with nothing created. A pushed `api/` route file with a real PHP parse error was accepted and listed as present by `lps api push`/`list`, while the route silently 404d at request time; `ApiFilesController::push_file()` now runs a real PHP syntax check before writing, rejecting with a clear 400. SEO endpoints (`lps seo`) returned a generic 500 for client-actionable conditions (multiple SEO plugins active, redirects unsupported by the active plugin) instead of the 409/400 used by the equivalent snippets/forms guards; dedicated exceptions now map these correctly, and `get_settings()`/`update_settings()` (which had no error handling at all before this) are covered too.

  Also fixes `lps composer init`'s generated scaffold, which required `composer/installers` without allow-listing it, so Composer 2.2+'s non-interactive plugin-trust gate blocked every real `composer push` through it. Error messages surfaced from a WordPress REST failure now include the server's full detail (e.g. the actual Composer trace) instead of just a generic summary, making failures like this one diagnosable from the CLI's own output.

## 0.18.0

### Minor Changes

- 2b6420c: Adds custom API routes: a versioned `api/` folder (`lps api push`/`pull`/`list` on the CLI) lets a project expose its own WP REST endpoints without hand-writing a plugin, deployed straight to `wp-content/loopress/api/` on Loopress Full and registered under `loopress-api/v1/<filename>`. One file, one class, one method per HTTP verb (`get`/`post`/`put`/`patch`/`delete`), resolved by filename convention (kebab-case -> PascalCase). Defaults to `manage_options` + Application Password auth like every other sync route, with explicit per-file overrides for `permission()` (e.g. an anonymous headless form endpoint) and `headers()` (CORS, including the OPTIONS preflight). Filenames are allowlisted against path traversal, deployed files get an auto-injected `ABSPATH` guard against direct HTTP access, and a bad file (parse error, class collision, throwing `permission()`/`headers()`) is skipped and logged rather than fataling `rest_api_init` or breaking other routes. Full only, like snippet sync: Light stays ACF+SEO only.
- 9383f6e: Adds a WordPress form-sync feature: `lps form list/pull/push` on the CLI, backed by new REST routes under `loopress/v1/forms` on Loopress Full (Light stays ACF+SEO only). The plugin side introduces a generic `FormProvider` abstraction, mirroring the existing snippet sync (Code Snippets/WPCode), with WPForms as the first supported plugin; more WordPress form plugins can be added as additional providers later. Forms are addressed by numeric id (no ACF-style stable key), pulled/pushed as one `<id>-<slug>.json` file per form, with orphan cleanup on pull and the same PUT-then-404-fallback-to-create dance as `lps snippet push`.

## 0.17.0

### Minor Changes

- 31790ce: Add `lps seo pull`, `lps seo push`, and `lps seo list` to sync SEO configuration as JSON files in Git: site-wide Titles & Meta settings (including per-post-type schema defaults), per-post SEO meta, and redirects. Works with either RankMath or Yoast SEO, whichever is active on the site, exactly one must be active, if both are active at once or neither is, every `seo` command fails with a clear error instead of guessing which plugin's data is authoritative. Redirects are only available when RankMath is active: Yoast's equivalent is a Premium-only feature this doesn't support, `seo pull` skips them quietly when unsupported and `seo push` fails clearly per file if you have local redirect files the active plugin can't take.

## 0.16.0

### Minor Changes

- 6f5712c: Add `lps acf pull`/`lps acf push`/`lps acf list`, which sync ACF (Advanced Custom Fields) field groups, post types, taxonomies, and options pages between the WordPress site and local JSON files, the same git-based workflow already available for snippets and Composer dependencies.

  Backed by new `loopress/v1/acf/*` endpoints on the WordPress plugin. Requires ACF to be installed and active; options pages additionally require ACF PRO.

- 6c557ec: Add `lps composer init`, which scaffolds a composer.json wired to WPackagist (repository, `composer/installers`, installer-paths) so WordPress.org plugins and themes can be added and installed through Composer instead of the native plugin API.

  `lps composer pull` now also pulls `composer.json` (previously only `composer.lock`), backed by a new `GET loopress/v1/composer/json` endpoint on the WordPress plugin, so local composer.json stays in sync with packages added or removed through the Loopress admin page.

### Patch Changes

- 9589ec1: From Beta to Alpha to reflect more status of the tool

## 0.15.0

### Minor Changes

- 69b5050: Replaced `lps project sync` with `lps project push` and `lps project pull`, matching the `push`/`pull` naming used by `snippet`, `plugin` and `composer`. `lps project push` creates/links local projects and environments on your Loopress account and pushes credentials (what `sync` did for local-to-remote). `lps project pull` fetches projects and environments already on your account that aren't configured locally yet, now works even when no project is configured locally.

### Patch Changes

- 83a65be: Stopped sending personal data to Sentry when reporting a crash. Command-line argument values (WordPress URLs, application passwords, tokens, emails) are now redacted, only flag names are kept for debugging context. Also disabled `sendDefaultPii` explicitly and set a static `serverName` instead of the machine's real hostname.

## 0.14.0

### Minor Changes

- 42c3956: Use oclif native config system
- 9a8f6b5: `lps plugin` commands now use WordPress core's native `wp/v2/plugins` REST API instead of a custom Loopress endpoint. As a result, plugin version pinning is no longer supported: `lps plugin add` no longer accepts a `[version]` argument, and `loopress.json` always stores `"latest"` for managed plugins. Pin an exact version through the `composer` command group and wpackagist instead.
- b27bd0c: Delay sentry load to improve performances

### Patch Changes

- 13e0495: Move WordPress app-password relay from website to API

## 0.13.0

### Minor Changes

- 6a18588: Add application password creation with open browser
- 01b3005: Add snippet publish command

## 0.12.0

### Minor Changes

- 8a3e52f: Sync projects and snippet files during push/pull

## 0.11.0

### Minor Changes

- 9754a14: Remove snippet provider and put it directl in plugins during init
- 0ab8400: Improve remove UX and synchronization with backend
- 616b2ab: Add `lps project sync` to push locally configured projects, environments and credentials to your Loopress account
- 908875c: Add upsert mechanism on snippet push
- 85b2fcf: Improve ux of project switch with separators

## 0.10.0

### Minor Changes

- Publish schemas on NPM

## 0.9.0

### Minor Changes

- f5bae31: Add list2 to improve UX
- 34a4a22: Setup sentry to monitor the CLI

## 0.8.0

### Minor Changes

- 540c702: Improve structure with fable
- 6122ddc: Align better sidecar file with WPCode api

## 0.7.0

### Minor Changes

- 56cca02: Refine command descriptions. Improve compatibility with WPCode. Add unit tests

## 0.6.0

### Minor Changes

- 18edf51: Add composer command

## 0.5.0

### Minor Changes

- 138acfd: Remove style commands in favor of snippets for custom CSS
- 6aba757: Use sidekick files to store snippets state
- 249b128: Add init command
- 7f4ac7c: CLI can read projectId in loopress.json
- 6aba757: Record deployments in Loopress console

## 0.4.0

### Minor Changes

- 2d33230: Add commands to manage plugins
- 2d33230: Add cli-plugins command as wrapper around oclif plugin plugins
- a3e2a67: Activate plugin after installation

## 0.3.0

### Minor Changes

- Add detection by id for push/pull of snippets

## 0.2.0

### Minor Changes

- 7a3642f: Add full snippet pull with various files

### Patch Changes

- 7b8b35d: Add ascii art of the logo

## 0.1.1

### Patch Changes

- Re-gnerate readme

## 0.1.0

### Minor Changes

- f66babd: Initial release
