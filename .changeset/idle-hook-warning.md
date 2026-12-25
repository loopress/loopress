---
"@loopress/cli": patch
---

`lps hook push` and `lps validate` warn about a hook file that uses `#[Action]`, `#[Filter]` or `#[Cron]` without importing it. Without the `use Loopress\Hooks\Attribute\Action;` line, PHP ignores the attribute, and the hook was pushed without ever running.
