---
"@loopress/cli": patch
---

`lps app pull` writes an app into the folder whose `loopress.app.json` declares its `name`. It used to create a second folder named after the app, and the next push then put the old build back on the site. `lps app push` and `lps app pull` refuse two folders that declare the same name, and `lps diff` warns about them.
