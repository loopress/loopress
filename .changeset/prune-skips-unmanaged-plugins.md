---
"@loopress/cli": patch
"@loopress/mcp": patch
---

`lps plugin push --prune` no longer deactivates premium plugins. It only deactivates active plugins missing from `loopress.json` that WordPress.org knows. The others, and any plugin whose WordPress.org lookup fails, are skipped with one `skipped <slug>` line each, and listed as `pruneSkipped` in `--dry-run` and `--json`.
