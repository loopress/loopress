---
"@loopress/cli": patch
---

An `environments.<name>.exclude` pattern now also matches a file or directory at the top of the project whose name starts with two dots (`..cache`): such a path was taken for one outside the project and never excluded. The warning about a link to another environment now shows the whole URL of a JSON-escaped link (`https:\/\/staging.example.com\/about`), not only its host.
