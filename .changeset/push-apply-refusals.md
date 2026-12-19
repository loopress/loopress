---
"@loopress/cli": patch
---

`form`, `page` and `snippet` pushes now write through the shared apply step. Their refusals (a form the site would strip, a form or snippet id that may come from another site, a snippet moved out of its site location, a same-slug page Loopress did not create) are decided before any write and still accepted with `--overwrite`. A push that fails partway on a write now saves its rollback snapshot and reports what it wrote, what failed and which restore point exists, like the other pushes. A refusal alone gives the same output as before.
