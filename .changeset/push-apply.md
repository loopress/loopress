---
"@loopress/cli": patch
---

`acf`, `block`, `cpt`, `menu`, `meta`, `option`, `pattern`, `role`, `taxonomy` and `theme style` pushes now write through one shared apply step. A push that fails partway still saves its rollback snapshot, then says what it wrote, what failed and which restore point exists, in the human output and as `partialPush` in the `--json` error. Nothing else in their messages, output or exit codes changes.
