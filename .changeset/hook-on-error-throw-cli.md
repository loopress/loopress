---
"@loopress/cli": minor
---

`lps hook push` prints the warnings the site returns, and `lps hook push --dry-run` prints them too, for a `#[Filter]` or `#[Action]` on a security hook (`user_has_cap`, `map_meta_cap`, `rest_authentication_errors`, `authenticate`, `determine_current_user`) declared without `onError: 'throw'`. `lps eject` binds a callback declared with `onError: 'throw'` without its `try/catch` wrapper.
