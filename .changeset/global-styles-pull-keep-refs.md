---
"@loopress/cli": patch
---

`lps theme style pull` now keeps the parts of a Global Styles file that did not change as you wrote them: changing one color on the site no longer expands every `var:preset|...` reference of the file.
