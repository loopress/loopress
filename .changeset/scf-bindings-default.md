---
"@loopress/cli": patch
---

With Secure Custom Fields, a field group written without `allow_in_bindings` no longer reads as drift after a push, and the next `lps acf push` is no longer refused by the outside-change check. An absent key is compared as its default, `false`, on both sides.
