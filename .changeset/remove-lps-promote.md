---
"@loopress/cli": minor
"@loopress/mcp": minor
---

Removed `lps promote` and the `promote` MCP tool. It pulled one environment into your working tree and pushed it to another with no commit in between, so what reached the target was what the source held, not what is in Git. Pull, review, commit, then push instead: `lps pull --env staging`, `git add -A`, `git commit`, `lps push --env production`.
