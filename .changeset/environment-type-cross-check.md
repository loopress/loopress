---
"@loopress/cli": minor
---

`lps project config` now checks the environment type you chose against what the site reports (`wp_get_environment_type()`) and stops on a mismatch, and `composer push`, `composer rollback` and `content copy` refuse a `local` environment whose site says otherwise. If the site cannot be reached the check is skipped. Plain HTTP is now accepted only for a `local` environment on a local-looking host (`localhost`, loopback and private IPs, single-label names, `.test`, `.local`, `.internal`, `.lan`, `.home.arpa`, `.ddev.site`, `.lndo.site`).
