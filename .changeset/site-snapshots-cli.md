---
"@loopress/cli": minor
---

Rollback and the outside-edit check now work from CI, a teammate's laptop and MCP pushes. After a push, the CLI also stores its rollback snapshot on the site (needs a plugin that has the snapshot routes), and `lps <resource> rollback`, `--list` and the check for changes made outside Loopress fall back to it when this machine has no local snapshot. `lps <resource> rollback --clear` deletes the snapshots of a resource, on your machine and on the site. Against an older plugin the CLI keeps its local snapshots and warns once.
