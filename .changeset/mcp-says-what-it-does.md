---
"@loopress/mcp": minor
"@loopress/cli": patch
---

The MCP server tells the agent more, and refuses what it cannot read. A dry run names the environment and its URL. An input the tool does not have (`environment` instead of `env`) is refused instead of ignored, and so is a value starting with `-`. A push confirmed with `overwrite` is refused when the site was edited again since the dry run. `diff` fails when it could not read the site, instead of answering "no drift". `push` and `diff` accept `app`, and `diff` accepts `block`.

In the CLI, `lps push` names the steps already pushed when it stops partway, `lps app push --dry-run --json` lists what each app would become, the dry run of `lps option rm --json` says whether the option is deleted on the site, and the `--json` of a usage error no longer holds the whole command manifest.
