---
"@loopress/wordpress-plugin": patch
---

The push history no longer reports every resource as changed after an update of ACF, WPForms, WordPress or Loopress, or after the site was cloned to another URL: a resource whose last push was taken on another version or another URL now shows as not tracked until the next push. Two pushes at the same moment also no longer lose a history entry.
