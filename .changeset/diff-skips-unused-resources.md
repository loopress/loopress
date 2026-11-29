---
'@loopress/cli': patch
---

`lps diff` skips the resources the project doesn't use, as `lps push` does: the composer files and menu locations a fresh site has are no longer reported as drift, so `lps push` then `lps diff` exits 0.
