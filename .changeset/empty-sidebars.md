---
"@loopress/cli": patch
---

An empty sidebar WordPress removes from `sidebars_widgets` on its own (opening Appearance > Widgets is enough) no longer reads as a change: `lps diff` stays in sync, `lps option pull` leaves the file as it is and the next push is not refused.
