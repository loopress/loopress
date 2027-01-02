# @loopress/mcp

## 0.42.1

### Patch Changes

- Updated dependencies [9505ae5]
- Updated dependencies [d9f0514]
- Updated dependencies [fb39554]
- Updated dependencies [e3c6539]
- Updated dependencies [2c2c828]
- Updated dependencies [0f43d7c]
- Updated dependencies [8d416a6]
- Updated dependencies [0f90cf5]
- Updated dependencies [24631c9]
- Updated dependencies [1b8ae2b]
- Updated dependencies [4056ef7]
- Updated dependencies [344d652]
  - @loopress/cli@0.42.1

## 0.42.0

### Minor Changes

- dac5c36: `lps theme child push` no longer deletes or overwrites what was changed on the server. When a file of the child theme was added, edited or deleted there since the last push, it stops before writing and names each file. `--overwrite` goes on, after saving the added and edited files in the snapshot, so `lps theme child rollback` puts them back. The dry run, `lps theme child diff` and `lps diff` show these files. The MCP tool `theme_child_push` takes `overwrite` too. Needs the matching Loopress Full: with an older one, the CLI warns that it cannot check.
- 48d9070: `--json` now carries the warnings a command prints in the terminal, and the reason each item of a push failed, in a `warnings` array next to the result or the error. A command that returns a list prints them on stderr instead. The MCP server passes them to the agent, in the dry run too.
- 8188f15: New `lps logs` command and `logs` MCP tool: read the end of the site's PHP log, filtered with `--since` (a duration, a date or the last push) and `--grep`. It needs Loopress Full and an up to date plugin.
- 925e38c: New `lps measure <route>` command and `measure` MCP tool: time a REST route now, with its status, number of SQL queries, median and slowest time, and the time and queries of each piece of code Loopress runs. Run it before and after a fix to check that it worked. It only sends `GET` requests, follows no redirect, and needs no Loopress account.
- 9e9e220: New `lps performance` command (alias `lps perf`) and `performance` MCP tool: the costliest endpoints, Loopress code with its file and line in your project, repeated SQL queries, outgoing calls and errors, filtered with `--since` and `--endpoint`. It needs Loopress Full and an up to date plugin.
- 4d68667: The MCP server tells the agent more, and refuses what it cannot read. A dry run names the environment and its URL. An input the tool does not have (`environment` instead of `env`) is refused instead of ignored, and so is a value starting with `-`. A push confirmed with `overwrite` is refused when an item listed as changed was edited again on the site between the dry run and the check made just before the push (with a CLI of the same version, and not for the child theme, Composer, plugin and theme version pushes, nor for the files a hook or route push deletes). A confirmation is also refused when the environment points at another URL since the dry run. `diff` fails when it could not read the site, instead of answering "no drift". `push` and `diff` accept `app`, and `diff` accepts `block`.
  
  In the CLI, `lps push` names the steps already pushed when it stops partway, `lps app push --dry-run --json` lists what each app would become, the dry run of `lps option rm --json` says whether the option is deleted on the site, and the `--json` of a usage error no longer holds the whole command manifest.

### Patch Changes

- 5959c6b: An agent can now confirm a push that uninstalls: `push`, `plugin_push`, `composer_push`, `theme_push` and `theme_version_push` no longer fail with "Re-run with --yes". The dry run of `lps plugin push`, `lps composer push` and `lps theme version push`, alone or inside `lps push` and `lps theme push`, now warns with the name of each plugin or theme it would uninstall and of each PHP library dropped from `composer.json` (the dependencies Composer removes with it are not named), and the MCP server asks the agent to get your agreement before it confirms.
- 0041bf5: The instructions given to AI agents for a slow site now use `measure` on the costly REST route before and after the fix, and compare the number of SQL queries.
- 2b38d33: A push that stops partway now usually tells the agent what reached the site, what failed and which snapshot undoes it (`partialPush`), as `lps <resource> push --json` already does. The server's instructions no longer say that apps cannot be rolled back.
- bdc7ad6: `lps diff` and `lps theme child diff` now compare the theme CSS with the site, under the `css` name: a stylesheet that differs is reported as drift instead of "Everything is in sync.".
- Updated dependencies [dac5c36]
- Updated dependencies [257c4ce]
- Updated dependencies [2497acb]
- Updated dependencies [274971c]
- Updated dependencies [313ab2a]
- Updated dependencies [313ab2a]
- Updated dependencies [2723ce8]
- Updated dependencies [bd70d86]
- Updated dependencies [274971c]
- Updated dependencies [48d9070]
- Updated dependencies [8188f15]
- Updated dependencies [925e38c]
- Updated dependencies [9e9e220]
- Updated dependencies [5959c6b]
- Updated dependencies [4d68667]
- Updated dependencies [f465700]
- Updated dependencies [edb2ac5]
- Updated dependencies [f386616]
- Updated dependencies [274971c]
- Updated dependencies [8fa0ec6]
- Updated dependencies [a922e9d]
- Updated dependencies [a75fc38]
- Updated dependencies [148e637]
- Updated dependencies [dfb2214]
- Updated dependencies [0100c68]
- Updated dependencies [eedb06e]
- Updated dependencies [2bbf853]
- Updated dependencies [15deb15]
- Updated dependencies [a75fc38]
- Updated dependencies [cc703b5]
- Updated dependencies [bd70d86]
- Updated dependencies [0133415]
- Updated dependencies [83d1bd3]
- Updated dependencies [1c9a8db]
- Updated dependencies [2b38d33]
- Updated dependencies [bdc7ad6]
- Updated dependencies [274971c]
- Updated dependencies [5ba359e]
- Updated dependencies [dfc9599]
- Updated dependencies [f247dad]
- Updated dependencies [274971c]
- Updated dependencies [274971c]
  - @loopress/cli@0.42.0

## 0.41.1

### Patch Changes

- 64e5358: A push, rm or rollback tool call that fails partway now keeps what the command wrote in the project, its rollback point under `.loopress/` included. Before, the items it had already written to the site could not be rolled back from the project. When a file cannot be copied back because the project changed meanwhile, the project's files are left as they are, the old name of a renamed file included, and the result names the folder that still holds the command's output (`writebackSnapshot`).
- b7ebc41: The pull tools (`pull`, `option_pull`, `acf_pull`, `app_pull`, `theme_pull`, `plugin_pull`, `composer_pull` and the other `_pull` tools) now refuse a `path`, or a `rootDir` or resource directory in `loopress.json`, that resolves outside the working directory (symlinks followed), and a symlink pointing outside among the files they write. The pull of one resource only checks what that resource writes. Run such a pull with `lps`.
- Updated dependencies [64e5358]
- Updated dependencies [bf995fa]
- Updated dependencies [bf995fa]
- Updated dependencies [7f1a276]
- Updated dependencies [7301bb7]
- Updated dependencies [7301bb7]
- Updated dependencies [9aa31a3]
- Updated dependencies [1582e99]
- Updated dependencies [bf995fa]
- Updated dependencies [1582e99]
- Updated dependencies [7301bb7]
- Updated dependencies [1582e99]
- Updated dependencies [7301bb7]
- Updated dependencies [c7b7abb]
- Updated dependencies [7301bb7]
- Updated dependencies [bf995fa]
- Updated dependencies [64e5358]
- Updated dependencies [64e5358]
- Updated dependencies [7301bb7]
- Updated dependencies [0036f46]
- Updated dependencies [7301bb7]
- Updated dependencies [9aa31a3]
- Updated dependencies [7301bb7]
- Updated dependencies [64e5358]
  - @loopress/cli@0.41.1

## 0.41.0

### Minor Changes

- 0660616: Removed `lps promote` and the `promote` MCP tool. It pulled one environment into your working tree and pushed it to another with no commit in between, so what reached the target was what the source held, not what is in Git. Pull, review, commit, then push instead: `lps pull --env staging`, `git add -A`, `git commit`, `lps push --env production`.

### Patch Changes

- 16c5b8e: Help texts and messages use the project's words: "page" instead of "static page", "Environment by name" for `--env`, "outside change check" instead of "drift check". The CLI reads the new `changedOutside` field of the plugin's push log and falls back to `drift`.
- Updated dependencies [dcd58d5]
- Updated dependencies [793d91a]
- Updated dependencies [b92026a]
- Updated dependencies [89cad9d]
- Updated dependencies [fa6f782]
- Updated dependencies [d370717]
- Updated dependencies [116410b]
- Updated dependencies [0fc56b3]
- Updated dependencies [0bf7bab]
- Updated dependencies [975b439]
- Updated dependencies [2aa2a51]
- Updated dependencies [9c5558c]
- Updated dependencies [064db47]
- Updated dependencies [b201405]
- Updated dependencies [c3db612]
- Updated dependencies [e9fe4ee]
- Updated dependencies [f478569]
- Updated dependencies [4eb70e1]
- Updated dependencies [bb381bd]
- Updated dependencies [0660616]
- Updated dependencies [16c5b8e]
- Updated dependencies [3001ee7]
- Updated dependencies [549da1a]
- Updated dependencies [06abd6b]
- Updated dependencies [b627ca0]
- Updated dependencies [7a2c4eb]
- Updated dependencies [d749ec8]
  - @loopress/cli@0.41.0

## 0.40.0

### Minor Changes

- 32b11d6: New `lps page rm <slug>` (and the `page_rm` MCP tool): shows the page's title and URL, warns when the front page, the posts page or a menu item points at it, saves a snapshot, moves the page to the WordPress trash (never a permanent delete, so its ID, menu items and SEO data come back) and deletes the local file once the site has trashed it. `lps page rollback` takes a removed page out of the trash and rewrites it from the snapshot.
- 2b6a4cc: Outside a Git repository (or without `git`), a pull now refuses to overwrite or delete an existing local file unless you pass `--overwrite`, because nothing can bring it back. It names the files and puts everything back. A pull that only creates files, or rewrites identical content, still goes through, and `--dry-run` lists the files and refuses nothing. Run `git init` to get an undo instead.
- 467e713: `lps cpt push` and `lps taxonomy push` now warn when a changed `rewrite.slug` makes the old URL prefix return a 404, with one line per lost path (`/books/ will return 404 after this push`) and a link to the new "Redirects after a rename" recipe. It is a warning only, shown on `--dry-run` too, and the paths are listed as `brokenUrls` in the `--json` output.

### Patch Changes

- 5c4a376: `lps content copy` takes `--skip-unsupported` (and the `content_copy` MCP tool a `skipUnsupported` input), passed to the push it runs. Without it, a project that uses what the local site can't hold (a snippet plugin that is not active, say) now stops before the local content is replaced, instead of after, with the same message as `lps push`.
- 9b30bc4: A mutating MCP tool now refuses, at the dry run, a `path` argument or a `loopress.json` resource directory (or `rootDir`) that resolves outside the working directory, symlinks followed. The private copy cannot freeze those, so they could be read differently when the change is applied. The error names the path and says to run that change with `lps`.
- 5290c9c: A function declared outside the class in a hook or route file, or a named function in a block's `render.php`, is now refused at push, with a message saying to make it a method. Either one could make every request (or every page using the block twice) a fatal "Cannot redeclare" that the CLI could not undo.
  
  The plugin also checks the body of a bracketed `namespace App { ... }` for code that runs at load time, as the CLI already did, and both refuse a `declare(...) { ... }` block, whose body runs at load time too.
- 7ab47b4: `lps option list` finds the plugin behind more options, about 5 times faster: it now also attributes names a plugin builds at run time (a `sprintf()` template, a concatenated prefix, or a prefix its other options share) as guesses, and reads each plugin file once instead of once per option name.
- b2339a4: `lps snippet pull` skips a snippet whose location has no Loopress equivalent (a WPCode snippet before the content, or on a WooCommerce hook) and names it with that location. It used to write the type's default location, so pushing that untouched pull moved the snippet on the site. `lps diff` leaves such a snippet out too, rather than reporting it as missing from the repo, and `lps snippet push` refuses to move it out of that location unless `--overwrite`.
- Updated dependencies [5fb42e7]
- Updated dependencies [8cd1d31]
- Updated dependencies [5ec8a77]
- Updated dependencies [8cf44ef]
- Updated dependencies [5c4a376]
- Updated dependencies [9c3bee7]
- Updated dependencies [a5b22fc]
- Updated dependencies [07b1f7a]
- Updated dependencies [dac4fd8]
- Updated dependencies [213f9c8]
- Updated dependencies [c70130b]
- Updated dependencies [102f040]
- Updated dependencies [5290c9c]
- Updated dependencies [0232c33]
- Updated dependencies [6782600]
- Updated dependencies [285ece3]
- Updated dependencies [b9e7272]
- Updated dependencies [32b11d6]
- Updated dependencies [79b4070]
- Updated dependencies [2b6a4cc]
- Updated dependencies [bc57653]
- Updated dependencies [4012c58]
- Updated dependencies [fd08c06]
- Updated dependencies [b9e7272]
- Updated dependencies [016ebe1]
- Updated dependencies [b2339a4]
- Updated dependencies [274d99c]
- Updated dependencies [6c2e8c4]
- Updated dependencies [467e713]
- Updated dependencies [0791854]
  - @loopress/cli@0.40.0

## 0.39.0

### Minor Changes

- a1a9afc: Require Node.js 22.13 or later. `lps` now runs `git` and `composer` through cross-spawn, so Windows command resolution and argument escaping work the same as on Linux and macOS (`composer.bat` included). Both programs are still looked up only in the absolute `PATH` entries, never in the project folder.
- a5fc900: Require Node.js 22.3 or later: `lps promote` copies the project with `fs.cp`, stable since Node 22.3.
- b733fb1: `lps theme template` is now `lps theme child` (`push`, `list`, `diff` and `rollback`, same flags and behavior), and the MCP tools `theme_template_push`, `theme_template_list` and `theme_template_rollback` are now `theme_child_push`, `theme_child_list` and `theme_child_rollback`. The `loopress.json` key `snippetsDir` is now `snippetDir`: the old key is still read, with a warning, when `snippetDir` is absent. The documentation reference pages say pull and push instead of download, deploy and sync.
- def8992: The MCP confirmation handshake is renamed. The `confirmToken` input and output field is now `confirmation` (the confirmation a dry run of the same tool returned: single use, expires, refused if the environment changed since), and a first call answers `status: "dryRun"` with its result under `dryRun` instead of `status: "preview"` and `preview`. There is no alias: clients must use the new names. `promote`'s arguments are described as "Environment to pull from" and "Environment to push to".

### Patch Changes

- 01c8bc2: The server instructions now link the Global Styles format to the themes documentation page, which replaced the old theme-styles page.
- 2d7b671: The MCP server instructions now say which resource fits which need (a dynamic block for markup in a template, a hook for behaviour, `api/` for data, `apps/` for interactive UI). Applying a push from the MCP server no longer fails with "Working directory is too large to snapshot" on a git project with large gitignored folders: files ignored by git are left out of the snapshot.
- Updated dependencies [f77bc35]
- Updated dependencies [1339e1c]
- Updated dependencies [b1ebbab]
- Updated dependencies [2e76007]
- Updated dependencies [efedf7c]
- Updated dependencies [8999f62]
- Updated dependencies [c934f1a]
- Updated dependencies [a629445]
- Updated dependencies [8b49ca1]
- Updated dependencies [2270a9f]
- Updated dependencies [3c1d2f7]
- Updated dependencies [a1a9afc]
- Updated dependencies [a5fc900]
- Updated dependencies [86dc11d]
- Updated dependencies [b733fb1]
- Updated dependencies [def8992]
- Updated dependencies [293bf13]
  - @loopress/cli@0.39.0

## 0.38.0

### Minor Changes

- dfaba02: `loopress.json` is what WordPress sees (plugins, themes, their active state), `composer.json` is what your PHP code needs (libraries). A `composer.json` no longer takes over the plugins and themes of `loopress.json`: adding a library does not change how your plugins are declared. `lps plugin push` and `lps theme version push` always read `loopress.json`, `lps plugin pull` and `lps theme version pull` always write it, `lps composer push` sends the libraries only, and `lps composer pull` leaves the `wpackagist-*` entries out of `composer.json`. A `wpackagist-plugin/*` or `wpackagist-theme/*` entry in `composer.json` is now an error for `lps validate` and the push commands, and the message gives the block to paste in `loopress.json`. The `--activate` flag of `lps plugin push` (and the `activate` input of the `plugin_push` tool) is removed, `loopress.json` records the active state.
- 7dbe894: REST routes are now named after WordPress's own word. `lps api` becomes `lps route` (`lps route push`, `pull`, `list`, `diff`, `rm`, `rollback`), `--only api` and `--skip api` become `route`, the `loopress.json` key `apiDir` becomes `routeDir`, its default directory `api/` becomes `routes/`, and the MCP tools `api_*` become `route_*`. The old command, flag value, key and an existing `api/` directory are still read with a warning, and will be removed at 1.0. Rename them now: `git mv api routes`, and `apiDir` to `routeDir` in `loopress.json`.
- 6b99c25: `lps hook rollback` and `lps api rollback` now do what their push did: a hook file or a REST route file the push added is deleted from the site. The objects to delete are listed first, a terminal asks and `--yes` skips the prompt (without a terminal, the rollback refuses without `--yes`). Configuration rollbacks stay additive and still name what they keep. `--overwrite` now overrides the outside change check on every rollback, as on a push, and `--yes` only skips prompts: a CI job that used `rollback --yes` over a change made on the site needs `--overwrite`. The MCP rollback tools take `overwrite`.
- 89d12ed: `lps pull` of an environment of type `production` now records the WordPress and PHP minor versions it runs in `loopress.json` (`"runtime": {"wordpress": "6.6", "php": "8.1"}`), and `lps status --env <name>` prints them. Other environment types never write it, and a plugin too old to report the versions leaves it untouched.
- 77bd0d3: New `lps smoke` command: after a push, it requests the home page and the link of every page Loopress manages, and fails on a 5xx, a WordPress critical error page or a hook that recorded a runtime error. It prints one line per URL, supports `--json`, and exits `1` on a failure. A 404 or 403 is not a failure. The MCP server gets a matching `smoke` tool.

### Patch Changes

- 1146e89: `lps plugin push --prune` no longer deactivates premium plugins. It only deactivates active plugins missing from `loopress.json` that WordPress.org knows. The others, and any plugin whose WordPress.org lookup fails, are skipped with one `skipped <slug>` line each, and listed as `pruneSkipped` in `--dry-run` and `--json`.
- Updated dependencies [c333690]
- Updated dependencies [d491697]
- Updated dependencies [c94b2ba]
- Updated dependencies [a76c24b]
- Updated dependencies [739871b]
- Updated dependencies [dfaba02]
- Updated dependencies [1146e89]
- Updated dependencies [281cbab]
- Updated dependencies [3638ab1]
- Updated dependencies [313de90]
- Updated dependencies [7dbe894]
- Updated dependencies [05f1cbb]
- Updated dependencies [0b01bbe]
- Updated dependencies [6b99c25]
- Updated dependencies [89d12ed]
- Updated dependencies [82833ba]
- Updated dependencies [77bd0d3]
- Updated dependencies [2f45ce6]
- Updated dependencies [3e44504]
- Updated dependencies [a613c8b]
  - @loopress/cli@0.38.0

## 0.37.0

### Minor Changes

- 8f83acb: Changing an environment of type `production` without a terminal now needs `--yes` and a recognized CI provider (GitHub Actions, GitLab CI, CircleCI and the other providers `ci-info` knows). `--yes` alone in a plain shell, or with a bare `CI=true`, is refused. Production checks (the promote warning, the prune confirmation) and the plain HTTP allowance for local environments now follow the environment's type, never its name.
- 831cc0a: `lps snippet push` (and the snippets step of `lps push`) now deletes site snippets that have no local file, like `lps hook push` and `lps api push`: they are listed first, `--dry-run` shows them, `--no-prune` keeps them, and production asks before deleting. It refuses when the snippets directory is empty but the site has snippets. New `lps snippet rm <id>` (and `snippet_rm` in the MCP server). A snippet id in a sidecar that has never been pushed to the environment is now checked against the site: if the snippet there has another name, the push refuses and names both, `--overwrite` forces it.

### Patch Changes

- 1cfd53c: The npm READMEs match the code again: the CLI README is regenerated (no more removed `seo` and `theme-styles` commands, about 60 missing commands added) and a test now fails when a command is missing from it, and the MCP README lists `lps eject` under the commands without a tool.
- 504fd02: A confirmed MCP write now leaves its traces in the project: the id files and renamed files the command wrote, and the `.loopress/` rollback snapshots, are copied back from the throwaway copy the command ran in, so a following CLI push does not create duplicates and `snippet_rollback` can list the snapshot. A file you edited in the project between the preview and the confirm is never overwritten: it is reported in `writebackConflicts`. The project's `.git` is reachable from the copy, so the deployment record finds its commit.
- Updated dependencies [146aa7d]
- Updated dependencies [04337d0]
- Updated dependencies [13a13ae]
- Updated dependencies [1cfd53c]
- Updated dependencies [08c1048]
- Updated dependencies [c4cd08d]
- Updated dependencies [073f0c4]
- Updated dependencies [b75b9f1]
- Updated dependencies [2f54acb]
- Updated dependencies [8f83acb]
- Updated dependencies [2beccdd]
- Updated dependencies [831cc0a]
- Updated dependencies [297cecb]
  - @loopress/cli@0.37.0

## 0.36.0

### Minor Changes

- c13eef2: Environments now have a type (`local`, `staging` or `production`) next to their name. `lps project config` asks the type first, then the name (free text, defaults to the type). The production confirmation in the CLI and the production refusal of the MCP server follow the type, so an environment called `live` or `prod` is protected like `production`. An environment saved without a type is refused until you run `lps project config`. The CLI also warns, without blocking, when the site's `wp_get_environment_type()` differs from the configured type.

### Patch Changes

- Updated dependencies [0875324]
- Updated dependencies [c13eef2]
- Updated dependencies [d58aded]
- Updated dependencies [8ff2508]
- Updated dependencies [2047b2f]
- Updated dependencies [3df9ead]
- Updated dependencies [80790ad]
- Updated dependencies [7c6acd9]
  - @loopress/cli@0.36.0

## 0.35.0

### Minor Changes

- b3376ed: New `lps plugin outdated`: compares each plugin of `loopress.json` to the latest WordPress.org version and prints the slug, current and latest versions and the jump (major, minor, patch). Plugins not on WordPress.org are listed as unknown, `--json` gives a machine-readable result, and the command exits 1 when a plugin is behind, so it works in CI. New MCP tool `plugin_outdated`.
- 2cef16c: New `lps plugin update [slug...]`: rewrites plugin versions in `loopress.json` to the latest WordPress.org release, for every plugin or only the named ones, without touching the site (`lps plugin push` applies them). `--minor` and `--patch` cap the jump, `--dry-run` previews and `--json` lists the changes. New MCP tool `plugin_update`.

### Patch Changes

- Updated dependencies [f0328ae]
- Updated dependencies [8bafdc8]
- Updated dependencies [4d16591]
- Updated dependencies [ad8ddb8]
- Updated dependencies [2cef16c]
- Updated dependencies [b3376ed]
- Updated dependencies [692ccc0]
- Updated dependencies [2cef16c]
- Updated dependencies [c00239d]
- Updated dependencies [420c5a3]
- Updated dependencies [5ef8768]
- Updated dependencies [498437b]
  - @loopress/cli@0.35.0

## 0.34.0

### Minor Changes

- 0d965b3: The `page_diff` and `theme_template_diff` tools are removed. Use the `diff` tool with `only: ["page"]` or `only: ["template", "part"]` instead.
- 5ec57f8: MCP tool names and inputs now follow the CLI. Tools are named `<topic>_<command>`, top-level commands bare (`push`, `pull`, `diff`, `status`, `doctor`, `promote`, `validate`); `template_*` is now `theme_template_*` and `theme_styles_*` is now `theme_style_*`. `app_remove` and `option_remove` are now `app_rm` and `option_rm`, the `*_rm` tools take `slug` instead of `filename`, and `option_rm` gains `localOnly` and `path` like `lps option rm`. The `diff` resource id `theme-styles` is now `theme-style`. The old names are no longer accepted, so update any agent prompt or config that names them.
- 22368b6: New opt-in `--skip-unsupported` flag on `lps push`, `lps pull` and `lps diff`, passed on by `lps promote`. A resource the project uses but the site can't hold (ACF inactive, no form or snippet plugin, a Full feature on Loopress Light) is reported skipped with its reason instead of refusing the push or failing the pull, the run exits 0, `--json` carries `status: "skipped"` and the reason, and a final warning lists the skipped resources with how to fix them. Without the flag nothing changes. The MCP `push`, `pull`, `diff` and `promote` tools take a matching `skipUnsupported` input.

### Patch Changes

- f1fbed3: Handle plugin dependencies (`Requires Plugins`): `lps plugin add` also adds the plugins a plugin requires (e.g. `woocommerce` for `dokan-lite`), and `lps plugin push` activates dependencies before the plugins that need them instead of failing on WordPress's `plugin_missing_dependencies` refusal.
- Updated dependencies [d7a8e80]
- Updated dependencies [aeea005]
- Updated dependencies [5042773]
- Updated dependencies [5ec57f8]
- Updated dependencies [2df0d69]
- Updated dependencies [c09a598]
- Updated dependencies [85af14c]
- Updated dependencies [f1fbed3]
- Updated dependencies [7c15780]
- Updated dependencies [86cab32]
- Updated dependencies [5ec57f8]
- Updated dependencies [3336323]
- Updated dependencies [22368b6]
  - @loopress/cli@0.34.0

## 0.33.0

### Minor Changes

- 0bf479c: Dynamic blocks (Loopress Full): `lps block push | pull | list | diff | rollback | rm` and the `block_*` MCP tools deploy `blocks/<slug>/` folders (`block.json` + `render.php`, optionally `style.css` and `view.js`) registered as the server-rendered block `loopress/<slug>`. Each block's CSS and JS load only where it renders, it works inside a Query Loop, and a `render.php` that throws renders nothing instead of breaking the page. `lps push`, `lps pull`, `lps diff` and `lps validate` include them.

### Patch Changes

- 47d5a68: Consistency fixes from the 2026-10-27 audit. `lps api` and `lps hook` help examples pass the directory as a positional argument (there is no `--path` flag), and the public-route warning links to docs.loopress.dev. `lps --help` describes the `app`, `form`, `hook`, `menu`, `option` and `page` topics. The MCP server reports its real version, and its missing-project error names `lps init`. Docs: API route and hook pushes are all or nothing, the declared resources appear in the workflow page, plus the snippet sidecar fields, the `project config` prompts and the push exceptions that do delete.
- 4613ded: Loopress Light no longer breaks the aggregate commands. `GET loopress/v1/capabilities` now lists the site's `modules`, and `lps pull`, `lps push` (dry run included), `lps diff` and so `lps promote` skip a Full-only step ("needs Loopress Full") when the project has no files for it. When it does, `lps push` refuses before pushing anything, `lps pull` and `lps diff` report it. `lps push` and `lps theme push` skip templates and parts when the project has none, even with `activateChildTheme` (use `lps theme activate` for an empty child), and `lps theme template push` alone refuses with "Nothing to push". The removed SEO module warning is gone.
- Updated dependencies [47d5a68]
- Updated dependencies [0bf479c]
- Updated dependencies [cbe0bd9]
- Updated dependencies [b038a67]
- Updated dependencies [4613ded]
- Updated dependencies [f24e50f]
- Updated dependencies [da7d681]
- Updated dependencies [b698800]
  - @loopress/cli@0.33.0

## 0.32.2

### Patch Changes

- ac984c0: `lps diff`, push dry runs and the outside-edit check no longer report drift on ACF field groups or Global Styles that are in sync. ACF stores every setting with its default (`wrapper`, `aria-label`...), which a hand- or agent-written field group leaves out: the local files are now compared as the site would store them, through a new read-only plugin route (`POST loopress/v1/acf/normalize/<type>`) that runs them through ACF's own validation without saving anything. Global Styles now compare a preset list and its origin-keyed form (`palette: [...]` and `palette: {custom: [...]}`) as the same, and a `var:preset|color|base` reference as its `var(--wp--preset--color--base)` expansion, the two forms WordPress rewrites on save. With a plugin older than this release, ACF files are compared as written, as before. If the site can't be read for the outside-edit check after an earlier push, the push now stops instead of skipping the check.
- Updated dependencies [ac984c0]
  - @loopress/cli@0.32.2

## 0.32.1

### Patch Changes

- 26fb36c: `lps validate` and `lps hook push` no longer reject a hook whose method outputs a template (`?> <p>...</p> <?php` inside the class) as "code outside the class": only inline HTML at the top level of the file is flagged, as the plugin does.
- Updated dependencies [26fb36c]
  - @loopress/cli@0.32.1

## 0.32.0

### Minor Changes

- 35310b3: The MCP server now tells a connecting agent what a Loopress project is and links the documentation of each file format, so an agent writes a Loopress hook instead of plain WordPress code. `lps validate` (and the MCP `validate_local` tool) now runs the same checks on hook and API route files as push: a valid file name, `declare(strict_types=1);` exactly once, and no code outside the class (a hand-written `ABSPATH` guard included, the plugin adds its own), and `declare(strict_types=1);` as the first statement. Those problems now surface before push; PHP syntax and class-name collisions are still checked by the server at push.
- ad06a9a: `lps page push` can now take over a page with the same slug that Loopress did not create, instead of refusing it. It lists those pages and asks once, or takes them over directly with `--overwrite` (required in CI and through the MCP server). The page keeps its URL and ID, so menus, links and SEO data keep working, and its original content is saved as a WordPress revision first.
- ad938a6: `lps push` and `lps pull` (and so `lps promote`, `lps content copy`, `push_all` and `pull_all`) now include Global Styles once the project tracks them, on a site whose active theme is a block theme, and skip them with a one-line note otherwise. Theme versions stay with `lps theme push`. ACF, forms and snippets are skipped when the project has no directory for them, so `lps push --dry-run` (and the `push_all` preview) no longer fails with a 409 on a site without a form plugin, and `lps diff` no longer reports such a resource as inconclusive.
- df54b2d: A push's dry run now says what it would change: each local item is `created`, `changed` or `unchanged` against the site, in the human output and under `changes` in `--json` (existing fields are kept). `lps acf push` also names the fields added, changed or removed in a changed field group, and `lps theme template push` lists templates, parts and CSS files separately, with `removed` for a file the child theme would drop. `lps push` and `lps theme push` now return each step's own result. The MCP push tools' previews are these results, and their descriptions now tell the agent so. The plugin's child theme endpoint reports a hash of each CSS file, so the dry run can tell whether the theme CSS changed.

### Patch Changes

- Updated dependencies [3f3beb9]
- Updated dependencies [35310b3]
- Updated dependencies [ad06a9a]
- Updated dependencies [ad938a6]
- Updated dependencies [df54b2d]
- Updated dependencies [515153d]
  - @loopress/cli@0.32.0

## 0.31.0

### Minor Changes

- 60ef881: New `content_copy` tool, the equivalent of `lps content copy`.
- ad4500c: `push_all`, `page_push` and every push tool with a matching `_rollback` tool take an optional `overwrite` boolean (the CLI's `--overwrite`): without it, a confirmed push over a change made on the site outside Loopress fails and names what it would overwrite.

### Patch Changes

- 90779f2: `project_promote` takes an optional `overwrite` boolean, passed to `lps promote --overwrite`.
- Updated dependencies [60ef881]
- Updated dependencies [5bb3a54]
- Updated dependencies [ad4500c]
- Updated dependencies [90779f2]
  - @loopress/cli@0.31.0

## 0.30.0

### Minor Changes

- a1a5147: New `cpt_push`, `cpt_pull`, `cpt_list`, `cpt_rm` and `cpt_rollback` tools for custom post types, and `project_diff` accepts `cpt`.
- 049d127: New `meta_push`, `meta_pull`, `meta_list`, `meta_rm` and `meta_rollback` tools, and `project_diff` accepts `meta`.
- 22894f6: Breaking: the `seo_list`, `seo_pull`, `seo_push` and `seo_rollback` tools are removed, following the removal of `lps seo`. Track SEO plugin settings with `option_add` (`rank-math-options-titles` or `wpseo_titles`) instead.
- cd4b340: New `role_*` and `pattern_*` tools (push, pull, list, rm, rollback), and `project_diff` accepts `role` and `pattern`.
- 66790cb: New `taxonomy_push`, `taxonomy_pull`, `taxonomy_list`, `taxonomy_rm` and `taxonomy_rollback` tools, and `project_diff` accepts `taxonomy`.
- 7139fd8: `template_push` now also pushes the theme CSS (`theme/css/`, `theme/blocks/`) to the Loopress child theme.

### Patch Changes

- aa60465: Commands no longer remember an environment. Without `--env`, they target the project's `local` environment, or its only environment when it has just one. A project with several environments and no `local` one needs `--env` on every command. `lps project switch` now picks a project only, and `lps project list` tags the default environment with `[default]` instead of an arrow on the switched one (`isDefault` replaces `isCurrent` per environment in `--json`). An existing `config.json` keeps working: the `env` field of `currentProject` is ignored and dropped on the next write.
- Updated dependencies [a1a5147]
- Updated dependencies [95d9f8c]
- Updated dependencies [aa60465]
- Updated dependencies [049d127]
- Updated dependencies [22894f6]
- Updated dependencies [03d3da0]
- Updated dependencies [cd4b340]
- Updated dependencies [3bbe20d]
- Updated dependencies [b87fa13]
- Updated dependencies [66790cb]
- Updated dependencies [7139fd8]
- Updated dependencies [5fdd7ee]
  - @loopress/cli@0.30.0

## 0.29.0

### Minor Changes

- cc5ede1: `lps plugin pull` no longer adds every plugin installed on the site. Plugins the project already tracks are refreshed, and the others are offered as a list to tick, unticked by default, so a pull from production doesn't bring its cache, security or backup plugins into the project. Without a terminal (`--yes`, `--json`, CI, the MCP server), only tracked plugins and those named with the new `--plugin <slug>` flag are written; the MCP `plugin_pull` tool takes them as `plugins`.
  
  Plugins under `require-dev` in `composer.json` are now installed on the `local` environment by `lps plugin push` and `lps composer push`, and still never on a remote site: use it for Query Monitor, or for a premium plugin's free edition while production runs the paid one.
- bee1b73: Breaking: everything theme related now lives under `lps theme`. `lps template push/list/diff` is now `lps theme template push/list/diff`, and the versions-only `lps theme push/pull` is now `lps theme version push/pull`. `lps theme push` now pushes the whole topic in order (versions, then templates and parts, then Global Styles), and `lps theme pull` pulls versions and Global Styles. `lps theme style push` accepts `--yes`. In the MCP server, `theme_push`/`theme_pull` now wrap the whole topic, the new `theme_version_push`/`theme_version_pull` keep the versions-only behavior, and the `template_*` tool names are unchanged. The `template` and `part` resource names for `lps diff --only/--skip` are unchanged.

### Patch Changes

- cc5ede1: A push's `--dry-run` now reads the target site, the same way `lps diff` does, instead of staying local. It used to announce ACF, SEO, forms or snippets as pushed on a site that would refuse them (plugin missing), and the real push then failed; the dry run now fails the same way. The MCP server's preview and pre-apply check, built on the dry run, benefit too. `lps push --dry-run` also says "would push" instead of "pushed".
- 69ed247: `lps acf`, `lps seo`, `lps form`, `lps menu` and `lps theme style` `push`/`pull` now accept `--json`. The MCP server runs every command with `--json`, so `acf_push`, `acf_pull`, `seo_push`, `seo_pull`, `form_push`, `form_pull`, `menu_push`, `menu_pull`, `theme_styles_push` and `theme_styles_pull` always failed with "Nonexistent flag: --json". A test now checks that every command the MCP server can call supports `--json`.
- 69ed247: The MCP server now refuses a change to `production` even when `env` is omitted and `production` is the active environment. Before, only an explicit `env: "production"` was refused, so `hook_rm`, `api_rm`, a `*_rollback` or a `push` with `prune` could reach production without any human confirmation. A mutating tool called without `env` now resolves the active environment first and pins it, so the confirmed call also applies to the environment that was previewed, even if the active one is switched in between. `lps status --json` reports the resolved `environment` name for this.
- 69ed247: `project_diff` now accepts `template`, `part` and `page` in `only`/`skip`, like `lps diff --only`.
- Updated dependencies [cc5ede1]
- Updated dependencies [426df4b]
- Updated dependencies [69ed247]
- Updated dependencies [69ed247]
- Updated dependencies [cc5ede1]
- Updated dependencies [69ed247]
- Updated dependencies [cc5ede1]
- Updated dependencies [b77aafe]
- Updated dependencies [e57f3a0]
- Updated dependencies [426df4b]
- Updated dependencies [bee1b73]
- Updated dependencies [a3c5097]
  - @loopress/cli@0.29.0

## 0.28.0

### Minor Changes

- cd9479d: `lps app push` now builds each app before pushing it: when `apps/<name>/package.json` has a `build` script, it runs with the app's package manager (from `packageManager`, else the nearest lockfile, else npm), on `--dry-run` too, so a forgotten rebuild no longer ships a stale `dist/` reported as "up to date". A failing build fails that app and uploads nothing. Pass `--no-build` (MCP: `noBuild`) when CI already built. Dependencies are never installed for you.
- 20a406c: Block templates and parts: `templates/<slug>.html` and `parts/<slug>.html` are written by `lps template push` as the files of a child theme of the active block theme, `<parent>-loopress`, the parent staying untouched. Any template of the hierarchy can be overridden, and a template with a `title`/`postTypes` header becomes a page template a static page picks with its `template` header (no header or footer part gives a bare page). Edits made in the Site Editor are never overwritten and show up as drift in `lps template diff` and `lps diff`. Part of `lps push` (before pages), `lps dev`, `lps init` and `lps validate`. MCP gains `template_push`, `template_list` and `template_diff`.
- 61350a3: Breaking: `lps theme-styles pull/push/diff/rollback` is now `lps theme style pull/push/diff/rollback`, grouped with the other theme commands. The `theme-styles` resource name for `lps diff --only/--skip` and the MCP tool names (`theme_styles_*`) are unchanged, and existing rollback snapshots still work.

### Patch Changes

- Updated dependencies [cd9479d]
- Updated dependencies [4d1c8af]
- Updated dependencies [4d1c8af]
- Updated dependencies [eb417c3]
- Updated dependencies [20a406c]
- Updated dependencies [b1c46ac]
- Updated dependencies [61350a3]
  - @loopress/cli@0.28.0

## 0.27.0

### Patch Changes

- bb32133: `lps dev` now also watches `hooks/` and pushes hook files on change. A request the Loopress plugin refuses on purpose with a 403 (for example reading a secret-looking option) now shows the plugin's own reason instead of "Authentication failed, check your credentials", and HTML entities in server messages (`&quot;`) are decoded. Errors from the Loopress cloud API now show the API's own message (validation errors included) instead of a generic "Request failed with status code 400".
  
  `lps validate` now checks JSON files at any depth (ACF's `acf/<type>/`, SEO's `post-meta/` and `redirects/` were silently skipped before), tracked option files (a missing `name`, `autoload` or `value` is reported), and the theme styles directory.
  
  `lps plugin add` and `lps theme add` support `--json`, and the MCP server gets matching `plugin_add` and `theme_add` tools (local `loopress.json` edit only).
  
  Rollback snapshots (`.loopress/snapshots/`, inside your project) hold the environment's full remote state; the `.loopress/` directory now writes its own `.gitignore` so they are never committed by accident.
  
  `lps push`, `lps pull` and `lps promote` with `--json` now print a single valid JSON document: the progress output of the resource commands they run goes to stderr instead of polluting stdout, which broke the MCP `push_all`, `pull_all` and `project_promote` tools. A failed aggregate run now lists each failed resource and its reason.
- e042cde: Fix the MCP server on Windows: every tool failed with `ENOENT` because it spawned `lps` without a shell, and Windows installs it as `lps.cmd`, which Node refuses to run directly. The server now starts the installed CLI's `bin/run.js` with its own Node, falling back to `lps` on `PATH` through `tinyexec`, which also works on Windows. `LPS_BIN` also accepts a `.js` file. `@loopress/cli` now exports its `package.json`, and the MCP server now declares Node 22 or later, like the CLI.
  
  `lps init` now adds `* text=auto eol=lf` to `.gitattributes`, so a checkout on Windows (CRLF by default) keeps the same bytes as what `pull` writes.
- Updated dependencies [1cd51fc]
- Updated dependencies [bb32133]
- Updated dependencies [d043549]
- Updated dependencies [bb32133]
- Updated dependencies [e042cde]
  - @loopress/cli@0.27.0

## 0.26.0

### Minor Changes

- b60df46: Adds `lps page push [SLUG]`, `lps page list` and `lps page diff` for static HTML pages (`pages/<slug>.html`, `pageDir` in `loopress.json`), with an optional `<!-- title: ... / status: draft|publish -->` header. Pages are part of `lps push`, `lps diff --only page`, `lps dev` and `lps init`, and are checked by `lps validate`. The MCP server gets matching `page_push`, `page_list` and `page_diff` tools, and a CLI command that exits non-zero with a regular JSON payload (a diff reporting drift) is now returned as a result instead of an error. Requires Loopress Full.

## 0.25.0

### Minor Changes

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

- d7aa371: The confirm-token handshake every mutating MCP tool uses now catches remote-state staleness, not just local-file staleness. Previously only a file swapped between the preview and confirmed calls was protected against (via a frozen working-tree copy); a remote change on WordPress in that same window (e.g. someone else editing the environment between a `snippet_rollback` preview and its confirm) could still be silently overwritten, since the confirmed call trusted the preview's drift check without re-checking it.
  
  The confirmed call now re-runs the same `--dry-run` once more right before applying, and refuses (`STALE_PREVIEW`) if it reports anything different from what the preview reported, instead of applying against stale data. This applies to every mutating tool generically (push, rm, prune, rollback, ...), not just rollback: each tool's own `--dry-run` output is compared as-is, so tools whose preview doesn't inspect remote state see no behavior change.

## 0.24.1

### Patch Changes

- cedc316: Security: the mutating-tool confirm handshake now applies from a frozen copy of the working tree, not a fresh disk read (F28).
  
  The two-call handshake bound the `confirmToken` to the CLI arguments, but the apply step re-read the files from disk, up to 5 minutes after the preview the caller approved. A file swapped in that window (a benign `snippets/foo.php` for a web shell) was pushed under an approval given against the old content.
  
  The preview call now copies the working directory to a temp dir (skipping `node_modules`, `.git`, `vendor`, `dist`), runs the dry-run against that copy, and the apply runs from the same copy. The snapshot is removed after the apply and on token expiry or eviction. Known gap, documented: an `lps --path` outside the working directory, or a `loopress.json` that maps a resource directory to an absolute path elsewhere, is still read live.

## 0.24.0

### Minor Changes

- 755b390: Added `hooks/`, a new resource for declaring WordPress actions, filters, and scheduled (cron) tasks as plain PHP files, deployed with `lps hook push`/`pull`/`list` (and `lps push`/`pull`/`diff`, `hook_push`/`hook_pull`/`hook_list` MCP tools). One file, one class, public methods attributed with `#[Action(hook, priority, acceptedArgs)]`, `#[Filter(hook, priority, acceptedArgs)]`, or `#[Cron(recurrence, hook?)]` bind straight to `add_action()`/`add_filter()`/WP-Cron (a `#[Cron]` job is just an action bound to a schedule instead of an existing WordPress event). Unlike a REST route, a bound hook runs unconditionally for every visitor with no permission check of its own, so every callback is wrapped to catch and log rather than propagate; a filter additionally fails open, returning the original value on a throw. Loopress Full only, same as custom API routes.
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

- 2867b83: The MCP server now exposes `acf`, `seo` and `form` tools (`_push`, `_pull`, `_list`), matching the CLI. `acf_*` takes an optional `type` array and `seo_*` an optional `postType` array to scope the operation.
- 479525f: The MCP server now exposes `push_all` and `pull_all`, wrapping `lps push` and `lps pull` so an agent can sync every resource in one call instead of eight. `push_all` uses the same dry-run/confirmToken handshake as the other mutating tools.

## 0.21.0

### Minor Changes

- ddce917: Initial release of `@loopress/mcp`: an MCP (Model Context Protocol) stdio server exposing `lps` operations (`snippet`/`page`/`api` push/pull/list, `plugin`/`composer` push/pull, `project_status`) as tool calls for AI agents, plus a `loopress://project/config` resource. It wraps the existing `lps` binary as a subprocess rather than depending on `@loopress/cli` internals, see `obsidian/Product/Loopress MCP.md`.

  Mutating tools (`*_push`) use a two-call handshake: called without `confirmToken`, they run a `--dry-run` preview and return a single-use, 5-minute `confirmToken`; called again with that token, they apply exactly what was previewed. There is no way to skip the preview in a single call, including for a `production` environment.
