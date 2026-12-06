---
"@loopress/cli": patch
---

An `environments.<name>.exclude` pattern now also matches a file or directory at the top of the project whose name starts with two dots (`..cache`): such a path was taken for one outside the project and never excluded.
