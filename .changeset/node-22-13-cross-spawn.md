---
"@loopress/cli": minor
"@loopress/mcp": minor
---

Require Node.js 22.13 or later. `lps` now runs `git` and `composer` through cross-spawn, so Windows command resolution and argument escaping work the same as on Linux and macOS (`composer.bat` included). Both programs are still looked up only in the absolute `PATH` entries, never in the project folder.
