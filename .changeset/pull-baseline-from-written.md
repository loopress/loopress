---
"@loopress/cli": patch
---

A pull now records the content it wrote as the baseline of the outside-edits check, instead of reading the site a second time. A change made on the site while a pull was running is no longer taken for already seen, so the next push warns about it instead of overwriting it.
