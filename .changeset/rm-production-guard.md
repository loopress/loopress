---
"@loopress/cli": patch
---

`lps cpt rm`, `taxonomy rm`, `meta rm`, `role rm`, `pattern rm`, `api rm`, `hook rm`, `block rm` and `snippet rm` now apply the production guard like a push does: on an environment of type `production`, `--yes` alone is refused outside a recognized CI, and a terminal still asks. Dry runs are unchanged.
