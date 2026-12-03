---
"@loopress/cli": minor
---

`lps project link` now adds what is missing on either side: it brings down the projects and environments your config lacks (no confirmation), asks before linking a local project or environment to the cloud one with the same name, sends up the ones Loopress has no match for (no confirmation, URLs that differ are never updated), and prints "Nothing to do" when both sides already match. `lps project import` is removed, with no alias: use `lps project link`. Environments brought down still need an Application Password, run `lps project config` for each one.
