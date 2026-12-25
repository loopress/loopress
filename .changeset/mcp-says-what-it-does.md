---
"@loopress/mcp": minor
"@loopress/cli": patch
---

The MCP server tells the agent more, and refuses what it cannot read. A dry run names the environment and its URL. An input the tool does not have (`environment` instead of `env`) is refused instead of ignored, and so is a value starting with `-`. A push confirmed with `overwrite` is refused when an item listed as changed was edited again on the site between the dry run and the check made just before the push (with a CLI of the same version, and not for the child theme, Composer, plugin and theme version pushes, nor for the files a hook or route push deletes). A confirmation is also refused when the environment points at another URL since the dry run. `diff` fails when it could not read the site, instead of answering "no drift". `push` and `diff` accept `app`, and `diff` accepts `block`.

In the CLI, `lps push` names the steps already pushed when it stops partway, `lps app push --dry-run --json` lists what each app would become, the dry run of `lps option rm --json` says whether the option is deleted on the site, and the `--json` of a usage error no longer holds the whole command manifest.
