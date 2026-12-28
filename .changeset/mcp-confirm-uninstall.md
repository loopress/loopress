---
"@loopress/mcp": patch
"@loopress/cli": patch
---

An agent can now confirm a push that uninstalls: `push`, `plugin_push`, `composer_push`, `theme_push` and `theme_version_push` no longer fail with "Re-run with --yes". The dry run of `lps plugin push`, `lps composer push` and `lps theme version push`, alone or inside `lps push` and `lps theme push`, now warns with the name of each plugin or theme it would uninstall and of each PHP library dropped from `composer.json` (the dependencies Composer removes with it are not named), and the MCP server asks the agent to get your agreement before it confirms.
