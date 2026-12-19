---
"@loopress/cli": minor
---

`lps push` now pushes single-page apps too, as `lps app push` does (the app's build runs first), right before pages. `lps diff` compares them with the `dist/` on disk, and `lps validate` checks their `loopress.app.json`. The id is `app`: `lps push --skip app` leaves them out, for a CI that builds elsewhere or has no dependencies installed.
