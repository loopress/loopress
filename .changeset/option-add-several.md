---
"@loopress/cli": minor
---

`lps option add` takes several option names in one call. A name that is refused (reserved, unreadable, missing) is reported and does not stop the others, the exit code is non-zero if any failed, and `--json` returns one entry per name (always a list now, a failed name is `{name, error}`). `lps option list --plugin <slug>` keeps only the options whose guessed source is that plugin, so `lps option list --plugin woocommerce --json | jq -r '.[].name'` feeds `lps option add`.
