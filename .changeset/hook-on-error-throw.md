---
"@loopress/wordpress-plugin": minor
---

`#[Filter]` and `#[Action]` take an `onError: 'throw'` argument for hooks that restrict something (`user_has_cap`, `rest_authentication_errors`, a guarding `template_redirect`): an error is still recorded, then rethrown, so the request fails instead of skipping the restriction. The default, `onError: 'catch'`, is unchanged. A push also warns, naming the file, method and hook, about a callback on a known security hook declared without it.
