---
"@loopress/cli": patch
---

When a hook uses an attribute argument Loopress does not know, the message of `lps eject` names the attribute as it is written in the file: `#[Action]` instead of `#[action]`.
