---
"@loopress/cli": patch
---

The CLI now sends at most six requests at once to one site. Before, a command handling several resource types, such as `lps diff`, could send more.
