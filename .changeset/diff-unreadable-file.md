---
"@loopress/cli": patch
---

`lps diff` no longer says "in sync" when a local file could not be read (not valid UTF-8, broken JSON): the resource is reported as not compared, naming the file, and the command exits `2`.
