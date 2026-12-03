---
"@loopress/cli": minor
---

`lps project link` now makes your machine config and Loopress match, both ways: it brings down the projects and environments your config lacks (no confirmation), sends up the ones Loopress lacks (still asks first), and prints "Nothing to do" when both sides already match. `lps project import` is removed, with no alias: use `lps project link`. Environments brought down still need an Application Password, run `lps project config` for each one.
