---
"@loopress/cli": patch
---

`lps cpt pull`, `lps taxonomy pull`, `lps meta pull` and `lps role pull` no longer rewrite a file that already says what the site says: a hand-written layout or key order stays as it is, so Git shows no diff.
