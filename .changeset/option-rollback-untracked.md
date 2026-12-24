---
"@loopress/cli": patch
---

`lps option rollback` no longer reports an outside change for an option whose local file is gone. It also puts back an option that declares `refs` (such as `page_on_front`) as the ID of its page, no longer as the page's path.
