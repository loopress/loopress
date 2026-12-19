---
"@loopress/cli": patch
---

`plugin`, `theme version` and `composer` pushes now plan from loopress.json (or composer.json) and write through the shared apply step. Their `--force` refusals (a plugin or theme installed outside Loopress, a downgrade) are decided by the plan before any write, with the same messages. A Composer sync that fails now still saves a rollback snapshot when the site changed.
