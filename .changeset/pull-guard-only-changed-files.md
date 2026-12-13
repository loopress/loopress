---
"@loopress/cli": patch
---

A pull now refuses only when it would change a file with uncommitted changes: an uncommitted file it keeps or rewrites with the same content no longer stops it, so the `lps pull` that `lps init` advises goes through. Option files no longer keep the site's `revision`, so a pull after `lps option push` leaves them as they are. `lps option add`, `lps option pull`, `lps block pull` and `lps theme style pull` now record what they read as the baseline of the next push's outside-edits check, so pushing a newly tracked option, or a change pulled from wp-admin, is no longer refused as an outside change. From a clone that never pulled or pushed, that refusal now says `since the last push`. A `lps theme style pull` of a site with no Global Styles customization records that empty state, so a Site Editor change made during the pull is still caught by the next push.
