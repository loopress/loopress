---
"@loopress/cli": patch
---

`lps app pull` removes from the build folder (`dist/`) the files the site's build no longer has, and lists them. They used to stay next to the pulled ones, so `lps diff` showed drift right after the pull, and the next push without a build step shipped a mix of two builds.
