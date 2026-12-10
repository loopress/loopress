---
"@loopress/cli": minor
"@loopress/mcp": minor
---

Require Node.js 22.13 or later. `lps` now runs `git` and `composer` through cross-spawn, so both resolve the same way on Windows as on Linux and macOS (`composer.bat` included), without going through a shell.
