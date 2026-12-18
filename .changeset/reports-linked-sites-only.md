---
"@loopress/cli": minor
---

Deployment records, drift reports and plugin audit reports are now sent only for an environment linked to Loopress (`lps project link`). For any other site nothing leaves, not even its URL, and the CLI prints a one-line hint instead. `lps login` now lists what is sent.
