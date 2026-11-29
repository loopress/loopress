---
"@loopress/cli": minor
"@loopress/mcp": minor
---

`lps pull` of an environment of type `production` now records the WordPress and PHP minor versions it runs in `loopress.json` (`"runtime": {"wordpress": "6.6", "php": "8.1"}`), and `lps status --env <name>` prints them. Other environment types never write it, and a plugin too old to report the versions leaves it untouched.
