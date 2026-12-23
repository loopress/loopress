---
"@loopress/cli": patch
---

A push whose writes landed but whose read of the site right after them failed once (a cut connection, a broken answer) now reads the site again before giving up. Before, it kept no rollback point and no baseline: `lps <resource> rollback` could not undo it, and the next push called its own writes a change made outside Loopress.
