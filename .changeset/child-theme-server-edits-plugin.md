---
"@loopress/wordpress-plugin": minor
---

The child theme now records a hash of every file a push writes, reports the files changed on the server since, and refuses a push when one changes while it runs. When the previous version of the child theme cannot be deleted (files owned by another user), the push succeeds with a warning instead of an error 500, and the next push removes what was left. On a multisite network, only a super admin can now save or read the snapshots of code and themes, and those saved before this version cannot be restored from the site.
