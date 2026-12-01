---
"@loopress/cli": minor
"@loopress/mcp": minor
---

`lps hook rollback` and `lps api rollback` now do what their push did: a hook file or a REST route file the push added is deleted from the site. The objects to delete are listed first, a terminal asks and `--yes` skips the prompt (without a terminal, the rollback refuses without `--yes`). Configuration rollbacks stay additive and still name what they keep. `--overwrite` now overrides the outside change check on every rollback, as on a push, and `--yes` only skips prompts: a CI job that used `rollback --yes` over a change made on the site needs `--overwrite`. The MCP rollback tools take `overwrite`.
