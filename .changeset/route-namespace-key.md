---
"@loopress/cli": minor
---

`api.namespace` in `loopress.json` is now `route.namespace`, like `lps route`. `api.namespace` is still read when `route.namespace` is absent, with a warning, until 1.0. `lps route pull` writes `route.namespace` and drops `api`.
