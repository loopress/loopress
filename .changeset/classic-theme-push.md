---
"@loopress/cli": minor
---

On a classic theme, `lps push` now refuses files in `theme/templates`, `theme/parts`, `theme/css` or `theme/blocks` before writing anything, instead of failing midway and leaving the resources after them unpushed, and `--skip-unsupported` pushes and compares everything else. Global Styles now follow one rule in every command: only a block theme has them, so `lps theme style push` and `lps theme style pull` also refuse a classic theme with a `theme.json` (Kadence and Hello Elementor for example), as `lps diff` already did.
