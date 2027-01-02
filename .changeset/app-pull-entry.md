---
"@loopress/cli": patch
---

`lps app pull` writes the `entry` of an app into its `loopress.app.json` when the build's `index.html` does not give the same one. It used to drop an explicit `entry`, so on another machine `lps diff` showed drift right after the pull and the next push failed, or changed the files the page loads.
