---
"@loopress/cli": minor
---

The WordPress Application Password of each environment is now stored under the `appPassword` key of `config.json`, and printed under that key by `lps project export` (it was `token`, which is not the Loopress account token). Existing configs and `LOOPRESS_CONFIG` secrets that still use `token` keep working with no warning; the CLI only writes `appPassword`.
