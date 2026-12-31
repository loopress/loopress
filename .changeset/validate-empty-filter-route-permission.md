---
"@loopress/cli": minor
---

`lps validate` warns about a `#[Filter]` method that returns nothing, which makes WordPress lose the value it filters (`lps hook push` warns too), and about a REST route method that does not say who can call it, which only administrators can.
