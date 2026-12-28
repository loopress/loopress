---
"@loopress/cli": minor
---

The CLI reads PHP files with a real parser. `lps hook push --dry-run` no longer misses a security hook grouped after another attribute (`#[Other(['x']), Filter('user_has_cap')]`), and the warning about a hook attribute that is not imported finds it there too. `lps eject` accepts hook attributes that are grouped, split over several lines, or on the same line as their method, and follows `use ... as` aliases. A route or hook file the parser cannot read never blocks a push: `lps validate` and `lps push` warn, and the site checks it.
