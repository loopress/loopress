---
"@loopress/cli": minor
---

`lps block pull` and `lps app pull` now plan before they write, like every other pull. A local block or app is removed only when the site held it at the last pull or push from this machine and no longer does: one created locally and never pushed is kept and listed as not on the site yet. An orphan folder with uncommitted changes in any of its files is kept with its own line instead of refusing the pull (`--overwrite` removes it). `lps app pull` downloads only the assets whose content differs from the local file. `lps pull` checks every resource before the first one writes: a refusal in any of them stops the run with nothing written, and an uncommitted orphan of any resource is kept as with its own pull.
