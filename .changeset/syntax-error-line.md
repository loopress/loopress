---
"@loopress/wordpress-plugin": patch
---

A pushed file refused for invalid PHP now names the right line, the one in your repo: the line was off by the lines Loopress adds to the deployed file. The reason is no longer empty on a server that displays PHP errors.
