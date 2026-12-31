---
"@loopress/cli": minor
---

`lps project config` now asks for the site URL first and reads the rest from the site: the project name defaults to the site title, the environment type is the one the site reports, and the environment is named after it. Running it again on the same URL renews the credentials and keeps the environment's name. When neither edition is active, it offers Loopress Full, Loopress Light or no install.
