---
"@loopress/cli": patch
---

`lps menu push`, `lps theme style push` and `lps validate` refuse a menu or Global Styles file with a misspelled key (`itmes`, `stlyes`) instead of pushing it as an empty menu or empty styles. A menu file now needs `items` (an empty menu is `"items": []`).
