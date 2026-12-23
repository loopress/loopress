---
"@loopress/cli": patch
---

A first push can be rolled back from another machine, and is protected there. The snapshot kept on the site of a push that started from nothing could not be read: from CI, a fresh checkout or a teammate's machine, `lps <resource> rollback` said there was no snapshot, and the next push overwrote an edit made on the site without a warning.
